"""憨憨 PT (HhanClub) 登录与每日签到插件（Camoufox + ddddocr，已淘汰 Selenium）。"""

from __future__ import annotations

import re
import time

from orbit_sdk import TaskContext, TaskResult

META = {
    "id": "hhpt",
    "name": "憨憨 PT 登录签到",
    "version": "1.2.0",
    "description": "使用 Camoufox 与共享 ddddocr 识别图形验证码登录并签到憨豆，自动解析累计天数与今日排名。",
    "needs_browser": True,
    "default_engine": "camoufox",
    "default_cron": "11 7 * * *",
    "interactive_auth": ["cookie"],
    "extra_deps": [],
    "config_schema": [
        {"key": "base_url", "label": "站点地址", "type": "url", "default": "https://hhanclub.top"},
        {"key": "max_captcha_attempts", "label": "图形码最大尝试次数", "type": "number", "default": 5},
        {"key": "username", "label": "用户名", "type": "secret", "required": True},
        {"key": "password", "label": "密码", "type": "secret", "required": True},
    ],
}


def parse_attendance_text(text: str) -> str:
    norm = " ".join(text.split())
    total = re.search(r"这是您的第\s*(\d+)\s*次签到", norm)
    days = re.search(r"已连续签到\s*(\d+)\s*天", norm)
    reward = re.search(r"本次签到获得\s*(\d+)\s*个憨豆", norm)
    rank = re.search(r"今日签到排名[：:]\s*(\d+\s*/\s*\d+)", norm)
    already = any(m in norm for m in ("今天已经签到", "今日已经签到", "今日已签到", "已经签过到"))

    if not reward and not already:
        raise RuntimeError("签到页未出现憨豆奖励或今日已签到标记")

    parts = ["签到成功"]
    if total:
        parts.append(f"累计第 {total.group(1)} 次")
    if days:
        parts.append(f"连续 {days.group(1)} 天")
    if reward:
        parts.append(f"获得 {reward.group(1)} 憨豆")
    elif already:
        parts.append("今日已领取")
    if rank:
        parts.append(f"排名 {re.sub(r'\\s+', '', rank.group(1))}")
    return "，".join(parts)


def run(ctx: TaskContext) -> TaskResult:
    base_url = str(ctx.config.get("base_url") or "https://hhanclub.top").rstrip("/")
    username = ctx.secrets.get("username", "").strip()
    password = ctx.secrets.get("password", "").strip()
    max_attempts = int(ctx.config.get("max_captcha_attempts") or 5)

    with ctx.browser(engine="camoufox") as br:
        page = br.open(f"{base_url}/attendance.php")
        ctx.solvers.turnstile(page, timeout=30.0)

        if "login.php" in page.url.lower():
            if not username or not password:
                return TaskResult.need_action("憨憨 PT 会话失效且未配置账密，请在实例设置中补充", action="cookie", cooldown=True)

            logged_in = False
            for attempt in range(1, max_attempts + 1):
                page.goto(f"{base_url}/login.php", wait_until="domcontentloaded", timeout=25000)
                ctx.solvers.turnstile(page, timeout=25.0)
                page.locator("input[name='username']").first.fill(username)
                page.locator("input[name='password']").first.fill(password)

                cap_img = page.locator("img[alt='CAPTCHA']").first
                if cap_img.count() > 0 and cap_img.is_visible():
                    code = ctx.solvers.ocr(cap_img.screenshot())
                    ctx.log.info(f"第 {attempt}/{max_attempts} 次图形码识别结果长度={len(code)}")
                    page.locator("input[name='imagestring']").first.fill(code)

                page.locator("input[type='submit'], button[type='submit']").first.click()
                time.sleep(3.5)
                if "login.php" not in page.url.lower() and "takelogin.php" not in page.url.lower():
                    logged_in = True
                    break

            if not logged_in:
                shot = ctx.save_screenshot(page, "hhpt_login_failed")
                return TaskResult.failed(f"连续 {max_attempts} 次未能通过憨憨 PT 登录验证", screenshot=shot)

            ctx.session.save_from_browser(br)
            page.goto(f"{base_url}/attendance.php", wait_until="domcontentloaded", timeout=25000)
            time.sleep(1.5)

        if "login.php" in page.url.lower():
            shot = ctx.save_screenshot(page, "hhpt_redirect_login")
            return TaskResult.failed("访问签到页时跳回登录页", screenshot=shot)

        msg = parse_attendance_text(page.locator("body").inner_text())
        return TaskResult.ok(msg, slot_tag="Camoufox · OCR")
