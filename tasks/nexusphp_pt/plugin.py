"""通用 PT 保号与签到插件（支持 NexusPHP、AGSV、M-Team、PTTime、KamePT、U2 动漫花园与 Gazelle/JPopsuki）。"""

from __future__ import annotations

import random
import time
from typing import Any
from urllib.parse import urljoin, urlsplit

from parsers import (
    discover_attendance_url,
    parse_gazelle_stats,
    parse_magic_and_streak,
    parse_u2_showup_form,
    parse_u2_showup_result,
)

from orbit_sdk import TaskContext, TaskResult

META = {
    "id": "nexusphp_pt",
    "name": "NexusPHP 通用 PT 保号签到",
    "version": "2.1.0",
    "description": "统一支持账密自动登录（AGSV / M-Team）、会话签到遇盾自动切 Camoufox（不可躺 / PTTime / KamePT）、U2 问答签到与 Gazelle 保号（JPopsuki）。",
    "needs_browser": True,
    "default_engine": "camoufox",
    "default_cron": "25 6 * * *",
    "interactive_auth": ["cookie"],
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

_CF_HINTS = (
    "just a moment",
    "challenge-platform",
    "cf-turnstile",
    "attention required",
    "请验证您是真人",
    "正在进行安全验证",
)


def _is_cf_challenge(status_code: int, html: str) -> bool:
    if status_code in (403, 503):
        return True
    low = html[:6000].lower()
    return any(h in low for h in _CF_HINTS)


def _is_mteam_logged_in(page) -> bool:
    try:
        txt = page.locator("body").inner_text()
        if any(k in txt for k in ("當前活動", "当前活动", "種子列表", "种子列表", "魔力值")):
            return True
    except Exception:
        pass
    return False


def _is_logged_in(url: str, html: str) -> bool:
    low_url = url.lower()
    if any(k in low_url for k in ("login.php", "/login", "portal.php", "takelogin.php")):
        return False
    return any(
        k in html
        for k in ("logout.php", "退出", "Logout", "签到", "簽到", "魔力", "UCoin", "Bonus:", "Ratio:", "attendance")
    )


def _load_merged_cookies(ctx: TaskContext, *, include_secret_cookie: bool = True) -> dict[str, str]:
    cookies = ctx.session.load_cookies_dict()
    if include_secret_cookie:
        cookie_raw = ctx.secrets.get("cookie", "").strip()
        if cookie_raw:
            for part in cookie_raw.split(";"):
                if "=" in part:
                    k, v = part.split("=", 1)
                    if k.strip():
                        cookies[k.strip()] = v.strip()
    return cookies


def _inject_cookies_if_needed(br: Any, site_url: str, cookies: dict[str, str]) -> None:
    if not cookies:
        return
    try:
        existing = {c.get("name") for c in br.context.cookies([site_url])}
    except Exception:
        existing = set()
    host = urlsplit(site_url).hostname or ""
    domain = "." + host.lstrip(".") if host else ""
    missing = [
        {"name": k, "value": v, "domain": domain, "path": "/", "secure": site_url.startswith("https")}
        for k, v in cookies.items()
        if k and k not in existing
    ]
    if missing and domain:
        try:
            br.context.add_cookies(missing)
        except Exception:
            pass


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


def _try_http_attendance(ctx: TaskContext, site_url: str, cookies: dict[str, str], *, slot_tag: str) -> tuple[TaskResult | None, bool]:
    """返回 (结果或 None, 是否遇到 CF 盾)。"""
    if not cookies:
        return None, False
    try:
        r_idx = ctx.http.get(f"{site_url}/index.php", cookies=cookies, headers={"Referer": f"{site_url}/"})
        if _is_cf_challenge(r_idx.status_code, r_idx.text):
            ctx.log.info(f"HTTP 访问 {site_url} 触发 Cloudflare 防护 (HTTP {r_idx.status_code})，准备切 Camoufox")
            return None, True
        if r_idx.status_code == 200 and _is_logged_in(str(r_idx.url), r_idx.text):
            attend_url = discover_attendance_url(site_url, r_idx.text)
            ctx.log.info(f"已验证登录态，正在访问签到入口: {attend_url}")
            r_att = ctx.http.get(attend_url, cookies=cookies, headers={"Referer": f"{site_url}/index.php"})
            if _is_cf_challenge(r_att.status_code, r_att.text):
                return None, True
            if r_att.status_code == 200 and _is_logged_in(str(r_att.url), r_att.text):
                summary = parse_magic_and_streak(r_att.text)
                ctx.log.info(f"HTTP PT 打卡成功: {summary}")
                return TaskResult.ok(summary, slot_tag=slot_tag), False
    except Exception as exc:
        ctx.log.warning(f"HTTP 访问异常，将尝试浏览器流程: {exc}")
    return None, False


def _run_keepalive(ctx: TaskContext, site_url: str) -> TaskResult:
    cookies = _load_merged_cookies(ctx, include_secret_cookie=True)
    need_browser = False
    if cookies:
        try:
            r = ctx.http.get(f"{site_url}/index.php", cookies=cookies, headers={"Referer": f"{site_url}/"})
            if _is_cf_challenge(r.status_code, r.text):
                need_browser = True
            elif r.status_code == 200 and _is_logged_in(str(r.url), r.text):
                summary = parse_gazelle_stats(r.text)
                ctx.log.info(f"{site_url} 保号活跃成功: {summary}")
                return TaskResult.ok(summary, slot_tag="纯 HTTP · 保号")
        except Exception as exc:
            ctx.log.warning(f"HTTP 保号访问失败: {exc}")
            need_browser = True

    username = ctx.secrets.get("username", "").strip()
    password = ctx.secrets.get("password", "").strip()
    if not need_browser and not (username and password):
        return TaskResult.need_action(
            f"{site_url} 会话已失效，请在急救面板导入最新 Cookie 或填写账号密码",
            action="cookie",
            cooldown=True,
        )

    with ctx.browser(engine="camoufox") as br:
        _inject_cookies_if_needed(br, site_url, cookies)
        page = br.open(f"{site_url}/index.php")
        ctx.solvers.turnstile(page, timeout=35.0)
        time.sleep(1.5)
        html_now = page.content()
        if _is_logged_in(page.url, html_now):
            ctx.session.save_from_browser(br)
            return TaskResult.ok(parse_gazelle_stats(html_now), slot_tag="Camoufox · 保号")

        if not (username and password):
            shot = ctx.save_screenshot(page, "pt_keepalive_expired")
            return TaskResult.need_action(
                f"{site_url} 会话已失效，请在急救面板导入最新 Cookie 或填写账号密码",
                action="cookie",
                screenshot=shot,
                cooldown=True,
            )

        user_el = page.locator("#username, input[name='username']").first
        pass_el = page.locator("#password, input[name='password'], input[type='password']").first
        if user_el.count() > 0 and pass_el.count() > 0:
            user_el.fill(username)
            pass_el.fill(password)
            keep = page.locator("#keeplogged, input[name='keeplogged']").first
            if keep.count() > 0 and not keep.is_checked():
                try:
                    keep.check()
                except Exception:
                    pass
            page.locator("input[name='login'], input[type='submit'], button[type='submit']").first.click()
            time.sleep(4.0)

        html_after = page.content()
        if _is_logged_in(page.url, html_after):
            ctx.session.save_from_browser(br)
            return TaskResult.ok(parse_gazelle_stats(html_after), slot_tag="Camoufox · 账密保号")
        shot = ctx.save_screenshot(page, "pt_keepalive_login_failed")
        return TaskResult.need_action(
            f"{site_url} 自动登录失败，请查看现场截图或核对凭据",
            action="cookie",
            screenshot=shot,
            cooldown=True,
        )


def _run_u2_showup(ctx: TaskContext, site_url: str) -> TaskResult:
    cookies = _load_merged_cookies(ctx, include_secret_cookie=True)
    if not cookies:
        return TaskResult.need_action("U2 尚未导入会话 Cookie，请在急救面板粘贴最新 Cookie", action="cookie", cooldown=True)

    showup_url = f"{site_url}/showup.php"
    r = ctx.http.get(showup_url, cookies=cookies, headers={"Referer": f"{site_url}/index.php"})
    if _is_cf_challenge(r.status_code, r.text):
        return TaskResult.failed(f"U2 触发 Cloudflare 防护 (HTTP {r.status_code})，请稍后重试或检查出口代理")

    if not _is_logged_in(str(r.url), r.text):
        return TaskResult.need_action("U2 会话已失效，请在急救面板粘贴最新 Cookie", action="cookie", cooldown=True)

    action, hidden, captchas = parse_u2_showup_form(r.text)
    if not action or not captchas:
        summary = parse_u2_showup_result(r.text, already=True)
        ctx.log.info(f"U2 无需重复签到: {summary}")
        return TaskResult.ok(summary, slot_tag="U2 · 已签")

    chosen_name, chosen_val = random.choice(captchas)
    message = str(ctx.config.get("showup_message") or "日常冒泡签到打卡~").strip()
    if len(message) < 5:
        message = "日常冒泡签到打卡~"

    form_data = dict(hidden)
    form_data["message"] = message
    form_data[chosen_name] = chosen_val
    post_url = urljoin(site_url + "/", action)
    ctx.log.info(f"U2 已解析问答表单（{len(captchas)} 选项），提交留言并完成签到")
    r_post = ctx.http.post(
        post_url,
        data=form_data,
        cookies=cookies,
        headers={"Referer": showup_url},
    )
    if r_post.status_code >= 400:
        return TaskResult.failed(f"U2 签到提交失败 (HTTP {r_post.status_code})")

    # 提交后拉取 showup.php 校验最终签到状态与最新 UCoin
    r_check = ctx.http.get(showup_url, cookies=cookies, headers={"Referer": post_url})
    check_html = r_check.text if r_check.status_code == 200 else r_post.text
    _, _, remaining = parse_u2_showup_form(check_html)
    if remaining and "已签到" not in check_html and "已经签到" not in check_html and "回答" not in r_post.text:
        return TaskResult.failed("U2 签到提交后仍显示待签到状态，可能题目已过期，请重跑一次")

    summary = parse_u2_showup_result(r_post.text + "\n" + check_html, already=False)
    ctx.log.info(f"U2 签到完成: {summary}")
    return TaskResult.ok(summary, slot_tag="U2 · 问答签到")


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

    if mode == "keepalive":
        return _run_keepalive(ctx, site_url)
    if mode == "u2_showup":
        return _run_u2_showup(ctx, site_url)

    merged_cookies = _load_merged_cookies(ctx, include_secret_cookie=(mode == "attend_http"))

    # 1. 优先尝试纯 HTTP 签到（会话模式合并手动 Cookie；账密模式只复用历史浏览器会话）
    if not is_mteam and merged_cookies:
        hit, hit_cf = _try_http_attendance(
            ctx,
            site_url,
            merged_cookies,
            slot_tag="纯 HTTP" if mode == "attend_http" else "会话复用",
        )
        if hit:
            return hit
        if mode == "attend_http" and not hit_cf and not (
            ctx.secrets.get("username", "").strip() and ctx.secrets.get("password", "").strip()
        ):
            return TaskResult.need_action(
                f"{site_url} 会话已失效，请在急救面板导入新 Cookie 或切换为账密模式",
                action="cookie",
                cooldown=True,
            )
    elif mode == "attend_http" and not merged_cookies and not (
        ctx.secrets.get("username", "").strip() and ctx.secrets.get("password", "").strip()
    ):
        return TaskResult.need_action(
            f"{site_url} 尚未配置会话 Cookie 或账号密码",
            action="cookie",
            cooldown=True,
        )

    username = ctx.secrets.get("username", "").strip()
    password = ctx.secrets.get("password", "").strip()
    totp_secret = ctx.secrets.get("totp_secret", "").strip()

    if is_mteam:
        if not username or not password:
            return TaskResult.need_action("M-Team 未配置用户名或密码", action="cookie", cooldown=True)
        return _run_mteam(ctx, site_url, username, password, totp_secret)

    # 2. 浏览器流程：遇 CF 盾的会话签到（如 KamePT）或账密自动登录（如 AGSV / 常规 NexusPHP）
    with ctx.browser(engine="camoufox") as br:
        if mode == "attend_http" and merged_cookies:
            _inject_cookies_if_needed(br, site_url, merged_cookies)
        page = br.open(f"{site_url}/index.php")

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

        ctx.solvers.turnstile(page, timeout=40.0)
        time.sleep(1.8)

        html_now = page.content()
        if _is_logged_in(page.url, html_now) and page.locator("input[type='password']").count() == 0:
            attend_url = discover_attendance_url(site_url, html_now)
            ctx.log.info(f"浏览器会话有效（已过盾），正在访问签到页: {attend_url}")
            page.goto(attend_url, wait_until="domcontentloaded", timeout=25000)
            ctx.solvers.turnstile(page, timeout=25.0)
            time.sleep(1.5)
            att_html = page.content()
            if _is_logged_in(page.url, att_html):
                ctx.session.save_from_browser(br)
                summary = parse_magic_and_streak(att_html)
                ctx.log.info(f"浏览器会话打卡成功: {summary}")
                return TaskResult.ok(summary, slot_tag="Camoufox · 过盾")

        if not username or not password:
            shot = ctx.save_screenshot(page, "pt_session_expired")
            return TaskResult.need_action(
                f"{site_url} 会话已失效且未配置账号密码，请在面板导入新 Cookie 或补充账密",
                action="cookie",
                screenshot=shot,
                cooldown=True,
            )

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

        inline_otp = page.locator("#two_step_code, input[name='two_step_code']").first
        if totp_secret and inline_otp.count() > 0 and inline_otp.is_visible():
            inline_otp.fill(ctx.solvers.totp(totp_secret))
            ctx.log.info("已填入登录表单内置二步验证码")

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

        deadline = time.monotonic() + 10.0
        while time.monotonic() < deadline:
            if "login" not in page.url.lower():
                break
            if validate_json is not None or dialog_msgs:
                time.sleep(0.8)
                break
            time.sleep(0.35)

        err_msg = _extract_login_error(page, dialog_msgs, validate_json)
        if err_msg and "login" in page.url.lower():
            shot = ctx.save_screenshot(page, "pt_login_rejected")
            return TaskResult.need_action(
                f"{site_url} 登录被拒绝：{err_msg}（已自动暂停以防锁 IP，请核对凭据）",
                action="cookie",
                screenshot=shot,
                cooldown=True,
            )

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
        attend_url = discover_attendance_url(site_url, page.content())
        page.goto(attend_url, wait_until="domcontentloaded", timeout=25000)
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
