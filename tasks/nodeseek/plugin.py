"""NodeSeek 每日签到插件（纯 HTTP 优先 + Camoufox Turnstile 过盾并在真实浏览器上下文内完成签到）。"""

from __future__ import annotations

import re

from orbit_sdk import TaskContext, TaskResult
from orbit_sdk.solvers import _CHALLENGE_STATE_JS

META = {
    "id": "nodeseek",
    "name": "NodeSeek 每日签到",
    "version": "2.4.0",
    "description": "优先 curl_cffi 复用 Cookie 签到；遇 CF 盾或过期时自动拉起 Camoufox 过 Turnstile 并在页面内完成登录（支持 2FA TOTP）与签到。",
    "needs_browser": True,
    "default_engine": "camoufox",
    "default_cron": "0 6 * * *",
    "interactive_auth": ["cookie"],
    "extra_deps": [],
    "config_schema": [
        {"key": "random_reward", "label": "随机鸡腿模式", "type": "boolean", "default": False},
        {"key": "account", "label": "账号 / 邮箱", "type": "secret", "required": False},
        {"key": "password", "label": "登录密码", "type": "secret", "required": False},
        {"key": "totp_secret", "label": "二步验证 TOTP 密钥（可选）", "type": "secret", "required": False},
        {"key": "cookie", "label": "会话 Cookie（可选）", "type": "secret", "required": False},
    ],
}

BASE_URL = "https://www.nodeseek.com"
BOARD_BUTTON = "button.btn:visible:is(:has-text('试试手气'), :has-text('鸡腿')):not(:has-text('登录后签到'))"
ALREADY_MARKERS = ("已完成签到", "请勿重复操作", "已经签到", "already signed", "already checked")
AUTH_EXPIRED_MARKERS = ("未登录", "login", "unauthorized", "无效", "user not found")


def _format_board_record(board_data: dict) -> str | None:
    rec = board_data.get("record")
    if not isinstance(rec, dict) or rec.get("gain") is None:
        return None
    gain = rec.get("gain")
    order = board_data.get("order")
    total = board_data.get("total")
    if order and total:
        return f"今日签到获得 {gain} 个鸡腿 · 排名 {order} / {total}"
    if order:
        return f"今日签到获得 {gain} 个鸡腿 · 排名第 {order}"
    return f"今日签到获得 {gain} 个鸡腿"


def _try_http_attendance(ctx: TaskContext, cookies: dict[str, str], random_flag: bool) -> tuple[bool, str, bool]:
    if not cookies:
        return False, "无可用 Cookie", True
    sess = ctx.curl_session()
    try:
        # 1) 先用对齐 Firefox 指纹的纯 HTTP 查询今日签到看板记录（已签到时 0.4s 直接拿回真实收益与排名，免开浏览器）
        try:
            r_board = sess.get(
                f"{BASE_URL}/api/attendance/board?page=1",
                cookies=cookies,
                allow_redirects=False,
                headers={
                    "Referer": f"{BASE_URL}/board",
                    "Accept": "application/json, text/plain, */*",
                },
            )
            if r_board.status_code == 429:
                return False, "触发频率限制 (HTTP 429)", False
            if r_board.status_code == 200 and "application/json" in (r_board.headers.get("content-type") or "").lower():
                rec_msg = _format_board_record(r_board.json())
                if rec_msg:
                    return True, rec_msg, False
        except Exception:
            pass

        # 2) 今日尚未签到时尝试纯 HTTP 提交；若遇 303/403 (CF Bot Management / fog 签名) 自动回退 Camoufox
        url = f"{BASE_URL}/api/attendance?random={'true' if random_flag else 'false'}"
        resp = sess.post(
            url,
            cookies=cookies,
            allow_redirects=False,
            headers={
                "Referer": f"{BASE_URL}/board",
                "Origin": BASE_URL,
                "Accept": "application/json, text/plain, */*",
            },
        )
        if resp.status_code == 429:
            return False, "触发频率限制 (HTTP 429)", False
        if resp.status_code in (301, 302, 303, 307, 308, 401, 403, 503):
            return False, f"HTTP {resp.status_code}", True
        raw_head = (resp.text or "")[:2000].lower()
        if (
            "just a moment" in raw_head
            or "正在进行安全验证" in raw_head
            or "_cf_chl_opt" in raw_head
            or "cannot get /api/attendance" in raw_head
        ):
            return False, f"触发 Cloudflare 验证拦截 (HTTP {resp.status_code})", True
        body = resp.json()
        msg = str(body.get("message") or body.get("msg") or "")
        if body.get("success") or any(m in msg.lower() for m in ALREADY_MARKERS):
            return True, msg or "签到成功", False
        if any(k in msg.lower() for k in AUTH_EXPIRED_MARKERS):
            return False, msg, True
        return False, msg or f"接口返回异常: {body}", False
    except Exception as exc:
        return False, f"HTTP 签到异常: {exc}", True
    finally:
        sess.close()


def _is_cf_gate_active(page) -> bool:
    try:
        return bool(
            page.evaluate(
                """() => {
                    const t = (document.title || '').toLowerCase();
                    if (t.startsWith('just a moment') || t.startsWith('请稍候') || t.startsWith('checking your browser')) return true;
                    return Boolean(document.querySelector('#challenge-running, #cf-challenge-running'));
                }"""
            )
        )
    except Exception:
        return False


def _login_in_browser(ctx: TaskContext, page, account: str, password: str, totp_secret: str = ""):
    if not account or not password:
        return False, TaskResult.need_action("NodeSeek 会话失效且未配置账号密码，请在急救面板导入最新 Cookie", action="cookie", cooldown=True)
    ctx.log.info("NodeSeek 会话未登录或已过期，正在打开登录页自动重新登录...")

    btn_sel = "#login-panel button.pure-button, #login-panel button[type='submit'], button.pure-button[type='submit']"
    code = ""
    responses: list[dict] = []

    def _failed(detail: str, tag: str = "login_failed"):
        message = f"NodeSeek {detail}"
        ctx.log.warn(message)
        return False, TaskResult.failed(message, screenshot=ctx.save_screenshot(page, tag))

    def _redact(message: str) -> str:
        for value in (password, totp_secret, code, account):
            if len(value) >= 4:
                message = message.replace(value, "***")
            elif value:
                message = re.sub(rf"(?<![a-zA-Z0-9]){re.escape(value)}(?![a-zA-Z0-9])", "***", message)
        return " ".join(message.split())[:180]

    def _on_resp(resp) -> None:
        if "/api/account/signIn" not in (resp.url or ""):
            return
        # 登录后可能立即跳转，在回调内读取响应体，避免原文档销毁后丢失结果。
        try:
            data = resp.json()
        except Exception:
            data = None
        parsed = isinstance(data, dict)
        if not parsed:
            data = {}
        message = data.get("message") or data.get("msg") or data.get("error") or ""
        responses.append(
            {
                "status": resp.status,
                "success": resp.status < 400 and bool(data.get("success")),
                "need2FA": resp.status != 429 and bool(data.get("need2FA")),
                "message": _redact(message) if isinstance(message, str) else "",
                "parsed": parsed,
            }
        )

    def _submit(*, second_factor: bool = False) -> dict:
        # 每个阶段只提交一次。等待期间继续分发 Playwright 网络事件。
        responses.clear()
        page.locator(btn_sel).first.click()
        for _ in range(18 if second_factor else 22):
            page.wait_for_timeout(800)
            if responses:
                result = responses[-1]
                if not result["parsed"] and result["status"] < 400 and "signIn" not in (page.url or ""):
                    result["success"] = True
                return result
            if "signIn" not in (page.url or ""):
                return {"success": True}
        alert = page.locator(".msc-content:visible, .msc-body:visible, .msc-title:visible").first
        return {"message": _redact(alert.inner_text()) if alert.count() else ""}

    page.on("response", _on_resp)
    stage = "登录"
    try:
        navigation = page.goto(f"{BASE_URL}/signIn.html", wait_until="domcontentloaded", timeout=25000)
        if navigation and navigation.status == 429:
            return _failed("登录页触发频率限制 (HTTP 429)")
        page.wait_for_timeout(1200)
        if _is_cf_gate_active(page) and not ctx.solvers.turnstile(page, timeout=50.0):
            return _failed("登录页前置 Cloudflare 验证超时", "turnstile_login_gate_timeout")

        try:
            page.wait_for_selector("#stacked-email", state="visible", timeout=18000)
        except Exception:
            if not ctx.solvers.turnstile(page, timeout=50.0):
                return _failed("登录页前置 Cloudflare 验证超时", "turnstile_login_gate_timeout")
            try:
                page.wait_for_selector("#stacked-email", state="visible", timeout=15000)
            except Exception:
                return _failed("登录表单未渲染，请检查现场截图", "signin_form_missing")

        page.locator("#stacked-email").click()
        page.fill("#stacked-email", account)
        page.locator("#stacked-password").click()
        page.fill("#stacked-password", password)
        if not ctx.solvers.turnstile(page, timeout=50.0):
            return _failed("登录表单 Turnstile 超时", "turnstile_login_timeout")

        result = _submit()
        # 有明确的失败消息时，不能因页面残留的验证码输入框再提交一次。
        if result.get("need2FA") or (
            not result.get("success")
            and not result.get("message")
            and result.get("status", 0) < 400
            and page.locator("[id='2fa']:visible").count()
        ):
            if not totp_secret:
                return False, TaskResult.need_action(
                    "NodeSeek 账号开启了二步验证（2FA），请在实例设置填写 TOTP 密钥或在急救面板导入最新 Cookie",
                    action="cookie",
                    cooldown=True,
                )
            stage = "二步验证"
            page.wait_for_selector("[id='2fa']", state="visible", timeout=8000)
            code = ctx.solvers.totp(totp_secret)
            page.fill("[id='2fa']", code)
            state = page.evaluate(_CHALLENGE_STATE_JS)
            if state["hasActiveTurnstile"] and not state["tokenLen"]:
                if not ctx.solvers.turnstile(page, timeout=50.0):
                    return _failed("二步验证 Turnstile 超时", "turnstile_2fa_timeout")
            result = _submit(second_factor=True)

        if result.get("success") and not result.get("need2FA"):
            ctx.log.info(f"NodeSeek {stage}通过")
            page.wait_for_timeout(1500)
            return True, None
        status = result.get("status")
        http = f" (HTTP {status})" if status else ""
        detail = result.get("message") or ("触发频率限制" if status == 429 else "接口未返回成功结果")
        if not status and not result.get("message"):
            detail = "等待接口响应超时"
        return _failed(f"{stage}失败{http}：{detail}")
    except Exception as exc:
        return _failed(f"{stage}失败（{type(exc).__name__}）")
    finally:
        try:
            page.remove_listener("response", _on_resp)
        except Exception:
            pass


def _fetch_board_record_in_page(page) -> str | None:
    try:
        data = page.evaluate(
            """async () => {
                const r = await fetch('/api/attendance/board?page=1', { credentials: 'include' });
                if (!r.ok) return null;
                return await r.json();
            }"""
        )
        if isinstance(data, dict):
            return _format_board_record(data)
    except Exception:
        pass
    return None


def _wait_board_ready(page) -> str:
    """等待 /board 签到组件完成加载（脱离 Loading 态），返回页面可见文本。"""
    for _ in range(18):
        page.wait_for_timeout(700)
        try:
            txt = page.locator("body").inner_text()
        except Exception:
            continue
        if any(k in txt for k in ("今日签到获得鸡腿", "今日还未签到", "试试手气", "登录后签到")):
            return txt
    return page.locator("body").inner_text()


def run(ctx: TaskContext) -> TaskResult:
    random_flag = bool(ctx.config.get("random_reward", False))
    cookies = ctx.session.load_cookies_dict("nodeseek.com")
    if not cookies and ctx.secrets.get("cookie"):
        for part in ctx.secrets["cookie"].split(";"):
            if "=" in part:
                k, v = part.split("=", 1)
                cookies[k.strip()] = v.strip()

    ok, msg, need_browser = _try_http_attendance(ctx, cookies, random_flag)
    if ok:
        ctx.log.info(f"纯 HTTP 签到完成: {msg}")
        return TaskResult.ok(msg, slot_tag="纯 HTTP")
    if not need_browser:
        ctx.log.warn(msg)
        return TaskResult.failed(msg)

    account = ctx.secrets.get("account", "").strip()
    password = ctx.secrets.get("password", "").strip()
    totp_secret = ctx.secrets.get("totp_secret", "").strip()
    ctx.log.warning(f"纯 HTTP 未通过 ({msg})，切换 Camoufox 过 Turnstile 并在浏览器内签到")

    with ctx.browser(engine="camoufox") as br:
        page = br.open(f"{BASE_URL}/board")
        if not ctx.solvers.turnstile(page, timeout=50.0):
            shot = ctx.save_screenshot(page, "turnstile_timeout")
            return TaskResult.failed("Cloudflare Turnstile 验证超时（建议检查代理出口）", screenshot=shot)

        board_txt = _wait_board_ready(page)
        rec_msg = _fetch_board_record_in_page(page)
        if rec_msg:
            ctx.session.save_from_browser(br)
            return TaskResult.ok(rec_msg, slot_tag="Camoufox")

        logged_in = "登录后签到" not in board_txt and (
            "今日签到获得鸡腿" in board_txt
            or "今日还未签到" in board_txt
            or page.locator(BOARD_BUTTON).count() > 0
        )
        if not logged_in and (
            "登录后签到" in board_txt
            or "signIn" in (page.url or "")
            or page.locator("#nsk-head a[href*='signIn']:visible").count() > 0
        ):
            ok_login, err_res = _login_in_browser(ctx, page, account, password, totp_secret)
            if not ok_login:
                return err_res
            ctx.session.save_from_browser(br)
            try:
                page.goto(f"{BASE_URL}/board", wait_until="domcontentloaded", timeout=25000)
            except Exception as exc:
                shot = ctx.save_screenshot(page, "board_after_login")
                return TaskResult.failed(f"登录后返回签到页失败（{type(exc).__name__}）", screenshot=shot)
            if not ctx.solvers.turnstile(page, timeout=40.0):
                shot = ctx.save_screenshot(page, "turnstile_board_after_login")
                return TaskResult.failed("登录后返回签到页 Turnstile 超时", screenshot=shot)
            board_txt = _wait_board_ready(page)
            rec_msg = _fetch_board_record_in_page(page)

        ctx.session.save_from_browser(br)

        # 1) 已签到状态：优先读取 /api/attendance/board?page=1 权威签到记录，其次解析页面文本
        if rec_msg:
            return TaskResult.ok(rec_msg, slot_tag="Camoufox")
        m_done = re.search(r"今日签到获得鸡腿\s*(\d+)\s*个(?:，当前排名第\s*(\d+))?", board_txt)
        if m_done:
            gain = m_done.group(1)
            rank_part = f" · 排名第 {m_done.group(2)}" if m_done.group(2) else ""
            return TaskResult.ok(f"今日签到获得 {gain} 个鸡腿{rank_part}", slot_tag="Camoufox")

        # 2) 待签到状态：等待并点击页面原生签到按钮（由页面主世界 fog 签名自动附加认证头）
        try:
            page.wait_for_selector(BOARD_BUTTON, state="visible", timeout=10000)
        except Exception:
            rec_retry = _fetch_board_record_in_page(page)
            if rec_retry:
                return TaskResult.ok(rec_retry, slot_tag="Camoufox")
        target_label = "试试手气" if random_flag else "鸡腿"
        btn = page.locator(f"{BOARD_BUTTON}:has-text('{target_label}')").first
        if btn.count() == 0:
            btn = page.locator(BOARD_BUTTON).first
        if btn.count() == 0:
            shot = ctx.save_screenshot(page, "signin_btn_missing")
            return TaskResult.failed("NodeSeek 签到页未找到签到按钮，请检查现场截图", screenshot=shot)

        att_api_res: list[dict] = []

        def _on_att_resp(resp) -> None:
            if "/api/attendance" in (resp.url or "") and "/board" not in (resp.url or ""):
                try:
                    data = resp.json()
                    if isinstance(data, dict):
                        att_api_res.append({"status": resp.status, "data": data})
                except Exception:
                    pass

        page.on("response", _on_att_resp)
        try:
            btn.click()
            for _ in range(16):
                page.wait_for_timeout(750)
                if att_api_res:
                    break
        finally:
            try:
                page.remove_listener("response", _on_att_resp)
            except Exception:
                pass

        ctx.session.save_from_browser(br)
        page.wait_for_timeout(1200)
        after_txt = page.locator("body").inner_text()

        if att_api_res:
            entry = att_api_res[-1]
            data = entry["data"]
            ctx.log.info(f"浏览器原生签到响应: HTTP {entry['status']} {data}")
            m = str(data.get("message") or data.get("msg") or "").strip()
            cur_coin = data.get("current")
            coin_part = f"（当前鸡腿 {cur_coin}）" if cur_coin is not None else ""
            if data.get("success") or any(k in m.lower() for k in ALREADY_MARKERS):
                return TaskResult.ok(f"{m or '签到成功'}{coin_part}", slot_tag="Camoufox")
            if m:
                return TaskResult.failed(f"NodeSeek 签到未通过：{m}")

        rec_after = _fetch_board_record_in_page(page)
        if rec_after:
            return TaskResult.ok(rec_after, slot_tag="Camoufox")

        m_after = re.search(r"今日签到获得鸡腿\s*(\d+)\s*个(?:，当前排名第\s*(\d+))?", after_txt)
        if m_after:
            gain = m_after.group(1)
            rank_part = f" · 排名第 {m_after.group(2)}" if m_after.group(2) else ""
            return TaskResult.ok(f"签到成功：获得 {gain} 个鸡腿{rank_part}", slot_tag="Camoufox")

        shot = ctx.save_screenshot(page, "attendance_failed")
        return TaskResult.failed("NodeSeek 点击签到后未收到成功回执，请检查现场截图", screenshot=shot)
