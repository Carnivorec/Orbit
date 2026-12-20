"""NodeSeek 每日签到插件（纯 HTTP 优先 + Camoufox Turnstile 自动补登）。"""

from __future__ import annotations

import time

from orbit_sdk import TaskContext, TaskResult

META = {
    "id": "nodeseek",
    "name": "NodeSeek 每日签到",
    "version": "2.0.0",
    "description": "优先使用 curl_cffi 复用 Cookie 签到鸡腿；会话失效时自动启动 Camoufox 过 Cloudflare Turnstile 盾重新登录。",
    "needs_browser": True,
    "default_engine": "camoufox",
    "default_cron": "0 6 * * *",
    "interactive_auth": ["cookie"],
    "extra_deps": [],
    "config_schema": [
        {"key": "random_reward", "label": "随机鸡腿模式", "type": "boolean", "default": False},
        {"key": "account", "label": "账号 / 邮箱", "type": "secret", "required": False},
        {"key": "password", "label": "登录密码", "type": "secret", "required": False},
        {"key": "cookie", "label": "会话 Cookie（可选）", "type": "secret", "required": False},
    ],
}

BASE_URL = "https://www.nodeseek.com"
ALREADY_MARKERS = ("已完成签到", "请勿重复操作", "已经签到", "already signed", "already checked")


def _try_http_attendance(ctx: TaskContext, cookies: dict[str, str], random_flag: bool) -> tuple[bool, str, bool]:
    """返回 (是否成功, 消息, 是否需要重新登录)。"""
    if not cookies:
        return False, "无可用 Cookie", True
    url = f"{BASE_URL}/api/attendance?random={'true' if random_flag else 'false'}"
    sess = ctx.curl_session(impersonate="chrome124")
    try:
        resp = sess.post(
            url,
            cookies=cookies,
            headers={
                "Referer": f"{BASE_URL}/board",
                "Origin": BASE_URL,
                "Accept": "application/json, text/plain, */*",
            },
        )
        if resp.status_code in (401, 403):
            return False, f"HTTP {resp.status_code}（会话失效或触发 CF 盾）", True
        body = resp.json()
        msg = str(body.get("message") or body.get("msg") or "")
        if body.get("success") or any(m in msg.lower() for m in ALREADY_MARKERS):
            return True, msg or "签到成功", False
        if any(k in msg.lower() for k in ("未登录", "login", "unauthorized", "无效")):
            return False, msg, True
        return False, msg or f"接口返回异常: {body}", False
    except Exception as exc:
        return False, f"HTTP 签到请求异常: {exc}", True
    finally:
        sess.close()


def run(ctx: TaskContext) -> TaskResult:
    random_flag = bool(ctx.config.get("random_reward", False))
    cookies = ctx.session.load_cookies_dict("nodeseek.com")
    if not cookies and ctx.secrets.get("cookie"):
        for part in ctx.secrets["cookie"].split(";"):
            if "=" in part:
                k, v = part.split("=", 1)
                cookies[k.strip()] = v.strip()

    ok, msg, need_login = _try_http_attendance(ctx, cookies, random_flag)
    if ok:
        ctx.log.info(f"纯 HTTP 签到完成: {msg}")
        return TaskResult.ok(msg, slot_tag="纯 HTTP")
    if not need_login:
        return TaskResult.failed(msg)

    account = ctx.secrets.get("account", "").strip()
    password = ctx.secrets.get("password", "").strip()
    if not account or not password:
        return TaskResult.need_action(
            f"{msg}；未配置账号密码，请在面板「会话急救」导入新 Cookie 或补充凭据",
            action="cookie",
            cooldown=True,
        )

    ctx.log.warn(f"纯 HTTP 签到未通过 ({msg})，切换 Camoufox 过 Turnstile 登录")
    with ctx.browser(engine="camoufox") as br:
        page = br.open(f"{BASE_URL}/signIn.html")
        if not ctx.solvers.turnstile(page, timeout=45.0):
            shot = ctx.save_screenshot(page, "turnstile_timeout")
            return TaskResult.failed("Cloudflare Turnstile 验证超时（建议检查代理出口）", screenshot=shot)

        page.wait_for_selector("#stacked-email", state="visible", timeout=15000)
        page.fill("#stacked-email", account)
        page.fill("#stacked-password", password)
        page.click("button[type='submit']")
        time.sleep(4.5)

        if "signIn" in page.url:
            shot = ctx.save_screenshot(page, "login_failed")
            return TaskResult.failed("提交登录后仍停留在登录页，请检查现场截图", screenshot=shot)

        ctx.session.save_from_browser(br)
        new_cookies = ctx.session.load_cookies_dict("nodeseek.com")

    ok2, msg2, _ = _try_http_attendance(ctx, new_cookies, random_flag)
    if ok2:
        return TaskResult.ok(f"重新登录并签到成功：{msg2}", slot_tag="Camoufox")
    return TaskResult.failed(f"已重新登录，但签到失败：{msg2}")
