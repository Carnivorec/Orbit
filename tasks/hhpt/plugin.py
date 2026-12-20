"""憨憨 PT (HhanClub) 登录与每日签到插件（Camoufox + 6位 ddddocr 识别）。"""

from __future__ import annotations

import re
import time

from orbit_sdk import TaskContext, TaskResult

META = {
    "id": "hhpt",
    "name": "憨憨 PT 登录签到",
    "version": "1.3.0",
    "description": "使用 Camoufox + 6 位 ddddocr 图形码识别完成每日登录与憨豆签到，解析累计天数与排名。",
    "needs_browser": True,
    "default_engine": "camoufox",
    "default_cron": "11 7 * * *",
    "interactive_auth": ["cookie"],
    "extra_deps": [],
    "config_schema": [
        {"key": "base_url", "label": "站点地址", "type": "url", "default": "https://hhanclub.top"},
        {"key": "max_captcha_attempts", "label": "图形码最大尝试次数", "type": "number", "default": 6},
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
        raise RuntimeError(f"签到页未出现憨豆奖励或已签到标记（页首文本: {norm[:90]}）")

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
    max_attempts = int(ctx.config.get("max_captcha_attempts") or 6)

    if not username or not password:
        return TaskResult.need_action("未配置憨憨 PT 用户名或密码", action="cookie", cooldown=True)

    with ctx.browser(engine="camoufox") as br:
        # 先清掉旧会话直接打开 login.php，与原脚本保持一致确保真实登录记录
        br.context.clear_cookies()
        page = br.open(f"{base_url}/login.php")
        if not ctx.solvers.turnstile(page, timeout=35.0):
            shot = ctx.save_screenshot(page, "hhpt_cf_timeout")
            return TaskResult.failed("憨憨 PT 登录页 Turnstile 超时", screenshot=shot)

        logged_in = False
        for attempt in range(1, max_attempts + 1):
            if attempt > 1:
                page.goto(f"{base_url}/login.php", wait_until="domcontentloaded", timeout=25000)
                time.sleep(1.5)
            try:
                page.wait_for_selector("input[name='username']", state="visible", timeout=15000)
            except Exception:
                if "login.php" not in page.url.lower():
                    logged_in = True
                    break
                continue

            code = ""
            cap_img = page.locator("img[alt='CAPTCHA']").first
            if cap_img.count() > 0 and cap_img.is_visible():
                raw_code = ctx.solvers.ocr(cap_img.screenshot())
                code = re.sub(r"[^A-Za-z0-9]", "", raw_code).upper()
                ctx.log.info(f"第 {attempt}/{max_attempts} 次图形码识别长度={len(code)}")
                if len(code) != 6:
                    ctx.log.warning(f"图形码长度非 6 位 ({len(code)})，刷新重试")
                    continue

            page.locator("input[name='username']").first.fill(username)
            page.locator("input[name='password']").first.fill(password)
            if code:
                page.locator("input[name='imagestring']").first.fill(code)
            time.sleep(0.8)
            submit = page.locator("input[type='submit'][value='登录'], input[type='submit'], button[type='submit']").first
            submit.click()
            time.sleep(4.0)

            cur_u = page.url.lower()
            if "login.php" not in cur_u and "takelogin.php" not in cur_u:
                logged_in = True
                ctx.log.info(f"第 {attempt} 次登录成功，进入站点")
                break
            body_err = page.locator("body").inner_text()
            if any(k in body_err for k in ("锁定", "禁用", "密码不正确", "密码错误")):
                shot = ctx.save_screenshot(page, "hhpt_risk_abort")
                return TaskResult.need_action(
                    f"憨憨 PT 登录触发提示，已立即中止防锁 IP：{body_err.strip()[:80]}",
                    action="cookie",
                    screenshot=shot,
                    cooldown=True,
                )

        if not logged_in:
            shot = ctx.save_screenshot(page, "hhpt_login_failed")
            return TaskResult.failed(f"连续 {max_attempts} 次未能通过憨憨 PT 登录验证", screenshot=shot)

        ctx.session.save_from_browser(br)
        page.goto(f"{base_url}/attendance.php", wait_until="domcontentloaded", timeout=25000)
        time.sleep(2.0)
        if "login.php" in page.url.lower():
            shot = ctx.save_screenshot(page, "hhpt_redirect_login")
            return TaskResult.failed("访问签到页跳回登录页", screenshot=shot)

        try:
            msg = parse_attendance_text(page.locator("body").inner_text())
        except Exception as exc:
            shot = ctx.save_screenshot(page, "hhpt_attend_parse_err")
            return TaskResult.failed(str(exc), screenshot=shot)
        return TaskResult.ok(msg, slot_tag="Camoufox · OCR")
