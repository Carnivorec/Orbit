"""点115 自动签到插件（支持多实例分别管理小号与代理，内置 Camoufox + Turnstile 过盾）。"""

from __future__ import annotations

import time

from orbit_sdk import TaskContext, TaskResult

META = {
    "id": "dian115",
    "name": "点115 自动签到",
    "version": "1.5.0",
    "description": "基于真实页面环境过 Turnstile 完成每日签到；多账号建议按同一插件新建多个任务实例并独立分配代理。",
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


def run(ctx: TaskContext) -> TaskResult:
    base_url = str(ctx.config.get("base_url") or "https://m.dian115.com").rstrip("/")
    account = ctx.secrets.get("account", "").strip()
    password = ctx.secrets.get("password", "").strip()
    if not account or not password:
        return TaskResult.need_action("未配置点115 登录账号或密码，请在实例设置中补充凭据", action="cookie", cooldown=True)

    with ctx.browser(engine="camoufox") as br:
        page = br.open(f"{base_url}/login")
        if not ctx.solvers.turnstile(page, timeout=45.0):
            shot = ctx.save_screenshot(page, "dian115_cf_timeout")
            return TaskResult.failed("点115 Turnstile 验证超时", screenshot=shot)

        # 若尚未登录则填写表单
        if "/login" in page.url:
            ctx.log.info("填写点115 登录表单并提交...")
            inputs = page.locator("input")
            if inputs.count() >= 2:
                inputs.nth(0).fill(account)
                inputs.nth(1).fill(password)
            submit = page.locator("button[type='submit'], button:has-text('登录')").first
            if submit.count() > 0:
                submit.click()
            time.sleep(4.0)

        if "/login" in page.url:
            shot = ctx.save_screenshot(page, "dian115_login_failed")
            return TaskResult.failed("点115 登录未跳转，请查看现场截图确认凭据或验证状态", screenshot=shot)

        ctx.session.save_from_browser(br)

        # 触发页面普通签到按钮或调用站内签到接口
        sign_btn = page.locator("button:has-text('签到'), a:has-text('签到')").first
        if sign_btn.count() > 0 and sign_btn.is_visible():
            sign_btn.click()
            time.sleep(2.5)
            body_text = page.locator("body").inner_text()
            if "已签到" in body_text or "签到成功" in body_text:
                return TaskResult.ok("点115 每日签到完成", slot_tag="Camoufox")

        # 回退调用站内门户签到 API（复用真实浏览器会话和签名上下文）
        api_res = page.evaluate(
            """async () => {
                try {
                    const r = await fetch('/api/portal/checkin', { method: 'POST', credentials: 'include' });
                    return { status: r.status, text: await r.text() };
                } catch (e) {
                    return { status: 0, text: String(e) };
                }
            }"""
        )
        txt = str(api_res.get("text") or "")
        if api_res.get("status") == 200 or "already_signed" in txt or "已签到" in txt:
            return TaskResult.ok(f"点115 签到完成 ({txt[:80]})", slot_tag="Camoufox")

        shot = ctx.save_screenshot(page, "dian115_signin_uncertain")
        return TaskResult.failed(f"点115 签到返回异常 (HTTP {api_res.get('status')})", screenshot=shot)
