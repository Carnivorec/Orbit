"""NodeSeek 每日签到插件（纯 HTTP 优先 + Camoufox Turnstile 过盾并在真实浏览器上下文内完成签到）。"""

from __future__ import annotations

import re
import time

from orbit_sdk import TaskContext, TaskResult

META = {
    "id": "nodeseek",
    "name": "NodeSeek 每日签到",
    "version": "2.3.0",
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
ALREADY_MARKERS = ("已完成签到", "请勿重复操作", "已经签到", "already signed", "already checked")
AUTH_EXPIRED_MARKERS = ("未登录", "login", "unauthorized", "无效", "user not found")


def _try_http_attendance(ctx: TaskContext, cookies: dict[str, str], random_flag: bool) -> tuple[bool, str, bool]:
    if not cookies:
        return False, "无可用 Cookie", True
    url = f"{BASE_URL}/api/attendance?random={'true' if random_flag else 'false'}"
    sess = ctx.curl_session()
    try:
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

    signin_api_res: list[dict] = []

    def _on_resp(resp) -> None:
        if "/api/account/signIn" in (resp.url or ""):
            try:
                data = resp.json()
                if isinstance(data, dict):
                    signin_api_res.append(
                        {
                            "status": resp.status,
                            "success": bool(data.get("success")),
                            "need2FA": bool(data.get("need2FA")),
                            "message": str(data.get("message") or data.get("error") or ""),
                        }
                    )
            except Exception:
                signin_api_res.append({"status": resp.status, "success": False, "need2FA": False, "message": f"HTTP {resp.status}"})

    page.on("response", _on_resp)
    try:
        page.goto(f"{BASE_URL}/signIn.html", wait_until="domcontentloaded", timeout=25000)
        time.sleep(1.2)
        if _is_cf_gate_active(page):
            if not ctx.solvers.turnstile(page, timeout=50.0):
                shot = ctx.save_screenshot(page, "turnstile_login_gate_timeout")
                return False, TaskResult.failed("NodeSeek 登录页前置 Cloudflare 验证超时", screenshot=shot)

        try:
            page.wait_for_selector("#stacked-email", state="visible", timeout=18000)
        except Exception:
            if not ctx.solvers.turnstile(page, timeout=50.0):
                shot = ctx.save_screenshot(page, "turnstile_login_gate_timeout")
                return False, TaskResult.failed("NodeSeek 登录页前置 Cloudflare 验证超时", screenshot=shot)
            try:
                page.wait_for_selector("#stacked-email", state="visible", timeout=15000)
            except Exception:
                shot = ctx.save_screenshot(page, "signin_form_missing")
                return False, TaskResult.failed("NodeSeek 登录表单未渲染，请检查现场截图", screenshot=shot)

        page.locator("#stacked-email").click()
        page.fill("#stacked-email", account)
        page.locator("#stacked-password").click()
        page.fill("#stacked-password", password)

        # 通过登录表单内部的内嵌 Turnstile
        if not ctx.solvers.turnstile(page, timeout=50.0):
            shot = ctx.save_screenshot(page, "turnstile_login_timeout")
            return False, TaskResult.failed("NodeSeek 登录表单 Turnstile 超时", screenshot=shot)

        btn_sel = "#login-panel button.pure-button, #login-panel button[type='submit'], button.pure-button[type='submit']"
        signin_api_res.clear()
        page.locator(btn_sel).first.click()

        for _ in range(22):
            time.sleep(0.8)
            if signin_api_res:
                latest = signin_api_res[-1]
                if latest.get("success") and not latest.get("need2FA"):
                    ctx.log.info("NodeSeek 账密登录接口验证成功")
                    time.sleep(1.5)
                    if "signIn" in (page.url or ""):
                        page.goto(f"{BASE_URL}/board", wait_until="domcontentloaded", timeout=25000)
                        time.sleep(1.5)
                    return True, None
                if latest.get("need2FA") or page.locator("[id='2fa']").count() > 0:
                    if not totp_secret:
                        return False, TaskResult.need_action(
                            "NodeSeek 账号开启了二步验证（2FA），请在实例设置填写 TOTP 密钥或在急救面板导入最新 Cookie",
                            action="cookie",
                            cooldown=True,
                        )
                    code = ctx.solvers.totp(totp_secret)
                    ctx.log.info("检测到 NodeSeek 2FA 验证框，已生成并提交 6 位 TOTP 动态码")
                    page.wait_for_selector("[id='2fa']", state="visible", timeout=8000)
                    page.fill("[id='2fa']", code)
                    signin_api_res.clear()
                    page.locator(btn_sel).first.click()
                    for _ in range(18):
                        time.sleep(0.8)
                        if signin_api_res:
                            res2 = signin_api_res[-1]
                            if res2.get("success"):
                                ctx.log.info("NodeSeek 2FA 二步验证通过")
                                time.sleep(1.5)
                                if "signIn" in (page.url or ""):
                                    page.goto(f"{BASE_URL}/board", wait_until="domcontentloaded", timeout=25000)
                                    time.sleep(1.5)
                                return True, None
                            err_2fa = res2.get("message") or "2FA 验证未通过"
                            return False, TaskResult.need_action(
                                f"NodeSeek 二步验证失败（已暂停防锁号）：{err_2fa}",
                                action="cookie",
                                cooldown=True,
                            )
                    break
                if not latest.get("success"):
                    err_msg = latest.get("message") or "登录接口返回失败"
                    ctx.log.warn(f"NodeSeek 登录接口返回: {err_msg}")
                    if any(k in err_msg for k in ("密码", "不存在", "封禁", "锁定", "频繁", "限制")):
                        return False, TaskResult.need_action(
                            f"NodeSeek 登录被拒绝（已暂停防锁号）：{err_msg}",
                            action="cookie",
                            cooldown=True,
                        )
                    break
            elif "signIn" not in (page.url or ""):
                return True, None

        alert_txt = ""
        try:
            if page.locator(".msc-content, .msc-body, .msc-title").count() > 0:
                alert_txt = (page.locator(".msc-content, .msc-body, .msc-title").first.inner_text() or "").strip()
        except Exception:
            pass
        detail = f"（提示：{alert_txt[:60]}）" if alert_txt else ""
        shot = ctx.save_screenshot(page, "login_failed")
        return False, TaskResult.failed(f"NodeSeek 登录未成功{detail}，请检查现场截图", screenshot=shot)
    finally:
        try:
            page.remove_listener("response", _on_resp)
        except Exception:
            pass


def _post_attendance_in_page(page, random_flag: bool) -> dict:
    att_url = f"/api/attendance?random={'true' if random_flag else 'false'}"
    return page.evaluate(
        """async (u) => {
            const r = await fetch(u, { method: 'POST', credentials: 'include', headers: { 'Accept': 'application/json' } });
            return { status: r.status, text: await r.text() };
        }""",
        att_url,
    )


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

        time.sleep(2.0)
        res = _post_attendance_in_page(page, random_flag)
        ctx.log.info(f"浏览器内签到响应: HTTP {res['status']} {res['text'][:120]}")

        # 若服务端判定会话未登录或已失效（如 USER NOT FOUND），直接走账密自动重登并补发签到
        low = str(res.get("text") or "").lower()
        if any(k in low for k in AUTH_EXPIRED_MARKERS) or "signIn" in (page.url or ""):
            ok_login, err_res = _login_in_browser(ctx, page, account, password, totp_secret)
            if not ok_login:
                return err_res
            ctx.session.save_from_browser(br)
            res = _post_attendance_in_page(page, random_flag)
            ctx.log.info(f"重登后签到响应: HTTP {res['status']} {res['text'][:120]}")
            low = str(res.get("text") or "").lower()
        else:
            ctx.session.save_from_browser(br)

        body_txt = page.locator("body").inner_text()
        m_drum = re.search(r"鸡腿\s*(\d+)", body_txt)
        drum_info = f"（当前鸡腿 {m_drum.group(1)}）" if m_drum else ""

        try:
            import json

            j = json.loads(res.get("text") or "{}")
            m = str(j.get("message") or j.get("msg") or "")
            if j.get("success") or any(k in m.lower() for k in ALREADY_MARKERS):
                return TaskResult.ok(f"{m or '签到完成'}{drum_info}", slot_tag="Camoufox")
        except Exception:
            pass
        if res.get("status") == 200 or any(k in low for k in ALREADY_MARKERS):
            return TaskResult.ok(f"NodeSeek 签到完成{drum_info}", slot_tag="Camoufox")

        shot = ctx.save_screenshot(page, "attendance_failed")
        return TaskResult.failed(f"NodeSeek 浏览器签到返回异常: HTTP {res.get('status')}", screenshot=shot)
