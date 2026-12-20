"""NexusPHP / M-Team 通用 PT 保号与签到插件（支持账密自动登录+会话复用、M-Team SPA + TOTP 与纯 Cookie）。"""

from __future__ import annotations

import time
from typing import Any

from parsers import parse_magic_and_streak

from orbit_sdk import TaskContext, TaskResult

META = {
    "id": "nexusphp_pt",
    "name": "NexusPHP 通用 PT 保号签到",
    "version": "2.0.0",
    "description": "支持账号密码自动登录（优先复用加密会话，过期自动重登，兼容 AGSV 单页 2FA、M-Team SPA+TOTP 及常规 NexusPHP 签到）。",
    "needs_browser": True,
    "default_engine": "camoufox",
    "default_cron": "25 6 * * *",
    "interactive_auth": ["cookie", "2fa"],
    "extra_deps": [],
}

_LOGIN_ERROR_HINTS = (
    "密码错误",
    "密码不正确",
    "用户名或密码",
    "账号或密码",
    "二步验证",
    "两步验证",
    "动态码",
    "验证码错误",
    "已被禁用",
    "被禁用",
    "登录失败",
    "尝试机会",
)


def _is_mteam_logged_in(page) -> bool:
    try:
        txt = page.locator("body").inner_text()
        if any(k in txt for k in ("當前活動", "当前活动", "種子列表", "种子列表", "魔力值")):
            return True
    except Exception:
        pass
    return False


def _is_nexusphp_logged_in(url: str, html: str) -> bool:
    low_url = url.lower()
    if "login" in low_url:
        return False
    return any(k in html for k in ("签到", "簽到", "魔力", "logout.php", "attendance"))


def _extract_login_error(page, dialog_msgs: list[str], validate_json: dict[str, Any] | None) -> str:
    if validate_json and validate_json.get("success") is False:
        msg = str(validate_json.get("msg") or validate_json.get("message") or "").strip()
        return msg or "站点拒绝登录（请核对账号、密码或二步验证）"
    if dialog_msgs:
        return dialog_msgs[-1].replace("登录失败:", "").replace("登录失败：", "").strip() or dialog_msgs[-1]
    try:
        body = " ".join(page.locator("body").inner_text().split())
        for hint in _LOGIN_ERROR_HINTS:
            if hint in body and "次连续登录失败" not in body:
                return body[:160]
    except Exception:
        pass
    return ""


def _try_http_attendance(ctx: TaskContext, site_url: str, cookies: dict[str, str], *, slot_tag: str) -> TaskResult | None:
    if not cookies:
        return None
    try:
        resp = ctx.http.get(
            f"{site_url}/attendance.php",
            cookies=cookies,
            headers={"Referer": f"{site_url}/"},
        )
        html = resp.text
        if resp.status_code == 200 and _is_nexusphp_logged_in(str(resp.url), html):
            summary = parse_magic_and_streak(html)
            ctx.log.info(f"HTTP PT 打卡成功: {summary}")
            return TaskResult.ok(summary, slot_tag=slot_tag)
    except Exception as exc:
        ctx.log.warning(f"HTTP 会话尝试失败，将改走浏览器流程: {exc}")
    return None


def _run_mteam(ctx: TaskContext, site_url: str, username: str, password: str, totp_secret: str) -> TaskResult:
    login_url = f"{site_url}/login"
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
                submit = page.locator(
                    "button:has-text('登 錄'), button:has-text('登录'), input[type='submit'], button[type='submit']"
                ).first
                submit.click()
                time.sleep(3.5)

            otp_el = page.locator("#otp-code, input[name='two_step_code'], input[name='otp'], input[placeholder*='6位']")
            if totp_secret and otp_el.count() > 0 and otp_el.first.is_visible():
                otp_code = ctx.solvers.totp(totp_secret)
                ctx.log.info("检测到双重验证界面，已生成并提交 6 位 TOTP 验证码")
                otp_el.first.fill(otp_code)
                btn2 = page.locator(
                    "button:has-text('登 錄'), button:has-text('登录'), button[type='submit'], input[type='submit']"
                ).first
                btn2.click()
                time.sleep(4.5)

        if _is_mteam_logged_in(page) or "/login" not in page.url.lower():
            ctx.session.save_from_browser(br)
            return TaskResult.ok(f"{site_url} 保号登录成功（已完成 TOTP 双重认证）", slot_tag="Camoufox · TOTP")
        shot = ctx.save_screenshot(page, "pt_login_failed")
        return TaskResult.failed("M-Team 登录后仍停留在验证页，请查看现场截图", screenshot=shot)


def run(ctx: TaskContext) -> TaskResult:
    site_url = str(ctx.config.get("site_url") or "").strip().rstrip("/")
    if not site_url:
        return TaskResult.need_action("请先在实例设置中填写 PT 站点地址 (site_url)", action="cookie", cooldown=True)

    mode = str(ctx.config.get("mode") or "login_and_attend")
    is_mteam = "m-team" in site_url.lower()
    saved_cookies = ctx.session.load_cookies_dict()

    # 1. 纯 Cookie 模式：合并手动 Cookie + 历史会话
    if mode == "attend_http":
        cookies = dict(saved_cookies)
        cookie_raw = ctx.secrets.get("cookie", "").strip()
        if cookie_raw:
            for part in cookie_raw.split(";"):
                if "=" in part:
                    k, v = part.split("=", 1)
                    cookies[k.strip()] = v.strip()
        hit = _try_http_attendance(ctx, site_url, cookies, slot_tag="纯 HTTP")
        if hit:
            return hit
        if not (ctx.secrets.get("username", "").strip() and ctx.secrets.get("password", "").strip()):
            return TaskResult.need_action(
                f"{site_url} Cookie 已失效，请在面板导入新 Cookie 或切换为账密模式",
                action="cookie",
                cooldown=True,
            )

    # 2. 账密模式（非 M-Team）：优先复用上次浏览器登录沉淀的加密会话，失效再自动用账密重登
    if not is_mteam and saved_cookies:
        hit = _try_http_attendance(ctx, site_url, saved_cookies, slot_tag="会话复用")
        if hit:
            return hit

    username = ctx.secrets.get("username", "").strip()
    password = ctx.secrets.get("password", "").strip()
    totp_secret = ctx.secrets.get("totp_secret", "").strip()
    if not username or not password:
        return TaskResult.need_action(
            f"{site_url} 未配置用户名或密码，请在实例设置填写账号密码后保存",
            action="cookie",
            cooldown=True,
        )

    if is_mteam:
        return _run_mteam(ctx, site_url, username, password, totp_secret)

    # 3. 标准 NexusPHP / AGSV 浏览器自动账密登录 + 打卡（保存会话供后续快速复用）
    with ctx.browser(engine="camoufox") as br:
        page = br.open(f"{site_url}/attendance.php")

        dialog_msgs: list[str] = []
        validate_json: dict[str, Any] | None = None

        def _on_dialog(dialog) -> None:
            dialog_msgs.append(dialog.message)
            try:
                dialog.dismiss()
            except Exception:
                pass

        def _on_response(resp) -> None:
            nonlocal validate_json
            if "loginvalidate.php" in resp.url.lower():
                try:
                    data = resp.json()
                    if isinstance(data, dict):
                        validate_json = data
                except Exception:
                    pass

        page.on("dialog", _on_dialog)
        page.on("response", _on_response)

        ctx.solvers.turnstile(page, timeout=35.0)
        time.sleep(1.5)

        html_now = page.content()
        if _is_nexusphp_logged_in(page.url, html_now) and page.locator("input[type='password']").count() == 0:
            ctx.session.save_from_browser(br)
            summary = parse_magic_and_streak(html_now)
            ctx.log.info(f"浏览器会话仍有效，已完成打卡: {summary}")
            return TaskResult.ok(summary, slot_tag="Camoufox · 会话")

        if "login" not in page.url.lower() and page.locator("input[type='password']").count() == 0:
            page.goto(f"{site_url}/login.php", wait_until="domcontentloaded", timeout=25000)
            ctx.solvers.turnstile(page, timeout=35.0)
            time.sleep(1.5)

        user_el = page.locator("#username, input[name='username'], input[name='email']").first
        pass_el = page.locator("#password, input[name='password'], input[type='password']").first
        if user_el.count() == 0 or pass_el.count() == 0:
            shot = ctx.save_screenshot(page, "pt_login_form_missing")
            return TaskResult.failed(f"{site_url} 未检测到登录输入框，请查看现场截图", screenshot=shot)

        user_el.fill(username)
        pass_el.fill(password)

        # 单页二步验证（如 AGSV 登录页同屏提供 #two_step_code）
        inline_otp = page.locator("#two_step_code, input[name='two_step_code']").first
        if totp_secret and inline_otp.count() > 0 and inline_otp.is_visible():
            inline_otp.fill(ctx.solvers.totp(totp_secret))
            ctx.log.info("已填入登录表单内置二步验证码")

        # 常规 NexusPHP 登录图形验证码（如存在）
        captcha_input = page.locator("input[name='imagestring']").first
        captcha_img = page.locator("img[src*='image.php']").first
        if captcha_input.count() > 0 and captcha_input.is_visible() and captcha_img.count() > 0:
            code = ctx.solvers.ocr(captcha_img.screenshot()).upper()
            if code:
                captcha_input.fill(code)
                ctx.log.info(f"已识别登录图形验证码（长度 {len(code)}）")

        submit = page.locator(
            "#loginBtn, button[type='submit'], input[type='submit'], button:has-text('登录'), button:has-text('登 錄')"
        ).first
        submit.click()

        # 等待跳转或 AJAX 响应（AGSV 使用 fetch('./loginvalidate.php') + window.location.href）
        deadline = time.monotonic() + 10.0
        while time.monotonic() < deadline:
            if "login" not in page.url.lower():
                break
            if validate_json is not None or dialog_msgs:
                time.sleep(0.8)
                break
            time.sleep(0.35)

        # 检查是否明确返回登录失败（立即冷却，防止触发 AGSV 10 次失败封 IP）
        err_msg = _extract_login_error(page, dialog_msgs, validate_json)
        if err_msg and "login" in page.url.lower():
            shot = ctx.save_screenshot(page, "pt_login_rejected")
            return TaskResult.need_action(
                f"{site_url} 登录被拒绝：{err_msg}（已自动暂停以防锁 IP，请核对凭据）",
                action="cookie",
                screenshot=shot,
                cooldown=True,
            )

        # 兼容两步式 TOTP（提交账密后才出现验证页）
        otp_step2 = page.locator("#otp-code, input[name='two_step_code'], input[name='otp']").first
        if "login" in page.url.lower() and totp_secret and otp_step2.count() > 0 and otp_step2.is_visible():
            otp_step2.fill(ctx.solvers.totp(totp_secret))
            ctx.log.info("已提交第二步 TOTP 验证码")
            page.locator("#loginBtn, button[type='submit'], input[type='submit']").first.click()
            time.sleep(4.0)

        if "login" in page.url.lower():
            shot = ctx.save_screenshot(page, "pt_login_failed")
            return TaskResult.failed(f"{site_url} 登录后仍停留在登录页，请查看现场截图", screenshot=shot)

        ctx.session.save_from_browser(br)
        ctx.log.info("账密登录成功，已保存加密会话，正在访问签到页")
        page.goto(f"{site_url}/attendance.php", wait_until="domcontentloaded", timeout=25000)
        ctx.solvers.turnstile(page, timeout=25.0)
        time.sleep(1.5)

        final_html = page.content()
        if "login" in page.url.lower():
            shot = ctx.save_screenshot(page, "pt_attend_redirect_login")
            return TaskResult.failed(f"{site_url} 访问签到页时回跳登录页，请查看现场截图", screenshot=shot)

        ctx.session.save_from_browser(br)
        summary = parse_magic_and_streak(final_html)
        ctx.log.info(f"PT 账密登录并打卡成功: {summary}")
        return TaskResult.ok(summary, slot_tag="Camoufox · 账密")
