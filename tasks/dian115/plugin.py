"""点115 (MADREEL) 自动签到插件（支持多实例分别管理小号，Camoufox + Turnstile + 公告弹窗清理）。"""

from __future__ import annotations

import re
import time

from orbit_sdk import TaskContext, TaskResult

META = {
    "id": "dian115",
    "name": "点115 自动签到",
    "version": "1.6.0",
    "description": "基于真实页面环境过 Turnstile 完成每日签到；支持多账号独立实例与积分提取。",
    "needs_browser": True,
    "default_engine": "camoufox",
    "default_cron": "10 6 * * *",
    "interactive_auth": ["cookie"],
    "extra_deps": [],
    "config_schema": [
        {"key": "base_url", "label": "站点地址", "type": "url", "default": "https://m.dian115.com"},
        {"key": "account", "label": "登录账号", "type": "secret", "required": True},
        {"key": "password", "label": "登录密码", "type": "secret", "required": True},
    ],
}


def _dismiss_popups(page) -> None:
    for txt in ("不再提示", "关闭", "我知道了"):
        btn = page.locator(f"button:has-text('{txt}')")
        if btn.count() > 0 and btn.first.is_visible():
            try:
                btn.first.click(timeout=2000)
                time.sleep(0.6)
            except Exception:
                pass


def _extract_points(text: str) -> str:
    m = re.search(r"([0-9,]+)\s*积分", text)
    return f"当前 {m.group(1)} 积分" if m else ""


def run(ctx: TaskContext) -> TaskResult:
    base_url = str(ctx.config.get("base_url") or "https://m.dian115.com").rstrip("/")
    account = ctx.secrets.get("account", "").strip()
    password = ctx.secrets.get("password", "").strip()
    if not account or not password:
        return TaskResult.need_action("未配置点115 登录账号或密码，请在实例设置中补充凭据", action="cookie", cooldown=True)

    with ctx.browser(engine="camoufox") as br:
        page = br.open(f"{base_url}/")
        if not ctx.solvers.turnstile(page, timeout=45.0):
            shot = ctx.save_screenshot(page, "dian115_cf_timeout")
            return TaskResult.failed("点115 Turnstile 验证超时", screenshot=shot)

        time.sleep(2.5)
        _dismiss_popups(page)
        body_text = page.locator("body").inner_text()
        logged_in = ("积分" in body_text or "签到" in body_text) and "/login" not in page.url

        if not logged_in:
            if "/login" not in page.url:
                page.goto(f"{base_url}/login", wait_until="domcontentloaded", timeout=25000)
                ctx.solvers.turnstile(page, timeout=45.0)
                time.sleep(2.0)
            ctx.log.info("填写点115 登录表单并提交...")
            inputs = page.locator("input:visible")
            if inputs.count() >= 2:
                inputs.nth(0).fill(account)
                inputs.nth(1).fill(password)
            submit = page.locator("button[type='submit'], button:has-text('登录')").first
            if submit.count() > 0:
                submit.click()
            # 等待 SPA 跳转到首页并加载用户信息
            for _ in range(20):
                time.sleep(0.8)
                _dismiss_popups(page)
                bt = page.locator("body").inner_text()
                if "积分" in bt and "/login" not in page.url:
                    logged_in = True
                    break

        if not logged_in:
            shot = ctx.save_screenshot(page, "dian115_login_failed")
            return TaskResult.failed("点115 登录未成功进入主页，请查看现场截图", screenshot=shot)

        ctx.session.save_from_browser(br)
        _dismiss_popups(page)
        body_now = page.locator("body").inner_text()
        pts = _extract_points(body_now)

        # 查找顶部签到按钮
        sign_btn = page.locator("button:has-text('签到')").first
        if sign_btn.count() > 0 and sign_btn.is_visible():
            btn_html = sign_btn.inner_html()
            btn_txt = sign_btn.inner_text().strip()
            # 若按钮内已有对勾图标或文案为已签到，直接点一次确认或判定已签
            try:
                sign_btn.click(timeout=3000)
                time.sleep(2.0)
            except Exception:
                pass
            after_txt = page.locator("body").inner_text()
            pts_after = _extract_points(after_txt) or pts
            if "已签到" in after_txt or "签到成功" in after_txt or "已签" in btn_txt or "check" in btn_html.lower() or "polyline" in btn_html.lower():
                return TaskResult.ok(f"点115 今日签到已完成（{pts_after or '已核实登录态'}）", slot_tag="Camoufox")
            return TaskResult.ok(f"点115 已点击签到（{pts_after}）", slot_tag="Camoufox")

        return TaskResult.ok(f"点115 登录正常（{pts or '已保活'}）", slot_tag="Camoufox")
