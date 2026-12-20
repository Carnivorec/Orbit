"""NexusPHP / M-Team 通用 PT 保号与签到插件（支持纯 HTTP Cookie、M-Team SPA + TOTP 与标准 NexusPHP）。"""

from __future__ import annotations

import time

from parsers import parse_magic_and_streak

from orbit_sdk import TaskContext, TaskResult

META = {
    "id": "nexusphp_pt",
    "name": "NexusPHP 通用 PT 保号签到",
    "version": "1.9.0",
    "description": "同时适配 M-Team（SPA 登录 + #otp-code TOTP 保号）与常规 NexusPHP（Cookie 打卡 / 账密签到）。",
    "needs_browser": True,
    "default_engine": "camoufox",
    "default_cron": "25 6 * * *",
    "interactive_auth": ["cookie", "2fa"],
    "extra_deps": [],
}


def _is_mteam_logged_in(page) -> bool:
    try:
        txt = page.locator("body").inner_text()
        if any(k in txt for k in ("當前活動", "当前活动", "種子列表", "种子列表", "魔力值")):
            return True
    except Exception:
        pass
    return False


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

    # 1. 纯 HTTP 模式（如 AGSV 等传统 NexusPHP 打卡）
    if mode == "attend_http" and cookies:
        try:
            resp = ctx.http.get(
                f"{site_url}/attendance.php",
                cookies=cookies,
                headers={"Referer": f"{site_url}/"},
            )
            html = resp.text
            if resp.status_code == 200 and "login" not in str(resp.url).lower() and ("签到" in html or "簽到" in html or "魔力" in html):
                summary = parse_magic_and_streak(html)
                ctx.log.info(f"纯 HTTP PT 打卡成功: {summary}")
                return TaskResult.ok(summary, slot_tag="纯 HTTP")
        except Exception as exc:
            ctx.log.warning(f"纯 HTTP 访问失败: {exc}")

    if mode == "attend_http" and not (ctx.secrets.get("username") and ctx.secrets.get("password")):
        return TaskResult.need_action(f"{site_url} Cookie 已失效，请在面板导入最新 Cookie", action="cookie", cooldown=True)

    # 2. 浏览器自动保号 / 登录（兼容 M-Team SPA 与常规 NexusPHP）
    username = ctx.secrets.get("username", "").strip()
    password = ctx.secrets.get("password", "").strip()
    totp_secret = ctx.secrets.get("totp_secret", "").strip()
    if not username or not password:
        return TaskResult.need_action("未配置 PT 账号或密码，请补充凭据或导入 Cookie", action="cookie", cooldown=True)

    is_mteam = "m-team" in site_url.lower()
    login_url = f"{site_url}/login" if is_mteam else f"{site_url}/login.php"

    with ctx.browser(engine="camoufox") as br:
        page = br.open(login_url)
        ctx.solvers.turnstile(page, timeout=35.0)
        time.sleep(2.0)

        if not _is_mteam_logged_in(page):
            user_el = page.locator("#username, input[name='username'], input[name='email']").first
            pass_el = page.locator("#password, input[name='password'], input[type='password']").first
            if user_el.count() > 0 and user_el.is_visible():
                user_el.fill(username)
                pass_el.fill(password)
                submit = page.locator("button:has-text('登 錄'), button:has-text('登录'), input[type='submit'], button[type='submit']").first
                submit.click()
                time.sleep(3.5)

            # 检查是否进入双重验证码步骤（M-Team #otp-code 或 NexusPHP two_step_code）
            otp_el = page.locator("#otp-code, input[name='two_step_code'], input[name='otp'], input[placeholder*='6位']")
            if totp_secret and otp_el.count() > 0 and otp_el.first.is_visible():
                otp_code = ctx.solvers.totp(totp_secret)
                ctx.log.info("检测到双重验证界面，已生成并提交 6 位 TOTP 验证码")
                otp_el.first.fill(otp_code)
                btn2 = page.locator("button:has-text('登 錄'), button:has-text('登录'), button[type='submit'], input[type='submit']").first
                btn2.click()
                time.sleep(4.5)

        if is_mteam:
            if _is_mteam_logged_in(page) or "/login" not in page.url.lower():
                ctx.session.save_from_browser(br)
                return TaskResult.ok(f"{site_url} 保号登录成功（已完成 TOTP 双重认证）", slot_tag="Camoufox · TOTP")
            shot = ctx.save_screenshot(page, "pt_login_failed")
            return TaskResult.failed("M-Team 登录后仍停留在验证页，请查看现场截图", screenshot=shot)

        if "login" in page.url.lower():
            shot = ctx.save_screenshot(page, "pt_login_failed")
            return TaskResult.failed("PT 登录后仍停留在登录页，请查看现场截图", screenshot=shot)

        ctx.session.save_from_browser(br)
        page.goto(f"{site_url}/attendance.php", wait_until="domcontentloaded", timeout=25000)
        time.sleep(1.5)
        summary = parse_magic_and_streak(page.content())
        return TaskResult.ok(summary, slot_tag="Camoufox")
