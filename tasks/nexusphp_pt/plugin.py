"""NexusPHP 通用 PT 保号与签到插件（同时覆盖 pt-auto-login 与 AGSV 等多站，支持 TOTP 与 CF 盾）。"""

from __future__ import annotations

import time

from parsers import parse_magic_and_streak

from orbit_sdk import TaskContext, TaskResult

META = {
    "id": "nexusphp_pt",
    "name": "NexusPHP 通用 PT 保号签到",
    "version": "1.8.0",
    "description": "一套模板服务多个 NexusPHP PT 站点（如 AGSV、常规保号站），支持纯 HTTP Cookie 打卡与 Camoufox+TOTP 自动保号登录。",
    "needs_browser": True,
    "default_engine": "camoufox",
    "default_cron": "25 6 * * *",
    "interactive_auth": ["cookie", "2fa"],
    "extra_deps": [],
}


def run(ctx: TaskContext) -> TaskResult:
    site_url = str(ctx.config.get("site_url") or "").strip().rstrip("/")
    if not site_url:
        return TaskResult.need_action("请先在实例设置中填写 PT 站点地址 (site_url)", action="cookie", cooldown=True)

    mode = str(ctx.config.get("mode") or "attend_http")
    cookie_raw = ctx.secrets.get("cookie", "").strip()
    cookies = ctx.session.load_cookies_dict()
    if cookie_raw:
        for part in cookie_raw.split(";"):
            if "=" in part:
                k, v = part.split("=", 1)
                cookies[k.strip()] = v.strip()

    # 1. 优先尝试纯 HTTP 打卡（免启浏览器）
    if cookies:
        try:
            resp = ctx.http.get(f"{site_url}/attendance.php", cookies=cookies, headers={"Referer": f"{site_url}/"})
            html = resp.text
            if resp.status_code == 200 and "login.php" not in str(resp.url) and ("签到" in html or "魔力" in html):
                summary = parse_magic_and_streak(html)
                ctx.log.info(f"纯 HTTP PT 打卡成功: {summary}")
                return TaskResult.ok(summary, slot_tag="纯 HTTP")
        except Exception as exc:
            ctx.log.warn(f"纯 HTTP 访问失败，尝试浏览器通道: {exc}")

    if mode == "attend_http" and not (ctx.secrets.get("username") and ctx.secrets.get("password")):
        return TaskResult.need_action(f"{site_url} Cookie 已失效，请在面板导入最新 Cookie", action="cookie", cooldown=True)

    # 2. 浏览器自动登录 + TOTP 保号与签到
    username = ctx.secrets.get("username", "").strip()
    password = ctx.secrets.get("password", "").strip()
    totp_secret = ctx.secrets.get("totp_secret", "").strip()
    if not username or not password:
        return TaskResult.need_action("未配置 PT 账号或密码，请补充凭据或导入 Cookie", action="cookie", cooldown=True)

    with ctx.browser(engine="camoufox") as br:
        page = br.open(f"{site_url}/login.php")
        if not ctx.solvers.turnstile(page, timeout=45.0):
            shot = ctx.save_screenshot(page, "pt_cf_timeout")
            return TaskResult.failed("PT 登录页 Turnstile 验证超时", screenshot=shot)

        if "login" in page.url.lower():
            user_el = page.locator("input[name='username'], input[name='email'], input[type='text']").first
            pass_el = page.locator("input[name='password'], input[type='password']").first
            user_el.fill(username)
            pass_el.fill(password)

            otp_el = page.locator("input[name='two_step_code'], input[name='otp'], input[name='code']")
            if totp_secret and otp_el.count() > 0 and otp_el.first.is_visible():
                otp_code = ctx.solvers.totp(totp_secret)
                otp_el.first.fill(otp_code)
                ctx.log.info("已自动生成并填入 TOTP 二步验证码")

            page.locator("input[type='submit'], button[type='submit']").first.click()
            time.sleep(4.0)

            # 部分站点在二次页面输入 TOTP
            otp_el2 = page.locator("input[name='two_step_code'], input[name='otp']")
            if totp_secret and otp_el2.count() > 0 and otp_el2.first.is_visible():
                otp_el2.first.fill(ctx.solvers.totp(totp_secret))
                page.locator("input[type='submit'], button[type='submit']").first.click()
                time.sleep(3.0)

        if "login" in page.url.lower():
            shot = ctx.save_screenshot(page, "pt_login_failed")
            return TaskResult.failed("PT 登录后仍停留在登录页，请查看现场截图", screenshot=shot)

        ctx.session.save_from_browser(br)
        page.goto(f"{site_url}/attendance.php", wait_until="domcontentloaded", timeout=25000)
        time.sleep(1.5)
        summary = parse_magic_and_streak(page.content())
        return TaskResult.ok(summary, slot_tag="Camoufox")
