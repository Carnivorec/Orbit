"""点115 (MADREEL) 自动签到插件（适配新版 /me/signin 运气/普通签到 + 严格回执校验）。"""

from __future__ import annotations

import re
import time
from typing import Any

from orbit_sdk import TaskContext, TaskResult

META = {
    "id": "dian115",
    "name": "点115 自动签到",
    "version": "2.0.1",
    "description": "基于 Camoufox 过 Turnstile 登录并访问 /me/signin 完成每日签到；支持运气签到（期望收益更高，默认）与普通签到切换，带接口回执严格核验。",
    "needs_browser": True,
    "default_engine": "camoufox",
    "default_cron": "10 6 * * *",
    "interactive_auth": ["cookie"],
    "extra_deps": [],
    "config_schema": [
        {"key": "base_url", "label": "站点地址", "type": "url", "default": "https://m.dian115.com"},
        {
            "key": "signin_mode",
            "label": "签到模式",
            "type": "select",
            "default": "lucky",
            "options": [
                {"value": "lucky", "label": "运气签到（默认，数学期望更高）"},
                {"value": "normal", "label": "普通签到（固定稳拿）"},
            ],
        },
        {"key": "account", "label": "登录账号", "type": "secret", "required": True},
        {"key": "password", "label": "登录密码", "type": "secret", "required": True},
    ],
}

_TIER_LABELS = {
    "jackpot": "大奖",
    "normal": "平手",
    "blank": "空签",
    "penalty": "倒霉",
}

_ALREADY_HINTS = (
    "今日已签到",
    "今天已签到",
    "今天已经签到",
    "今日已经签到",
    "已完成签到",
    "已签过",
    "already signed",
    "already checked",
)


def _dismiss_popups(page: Any) -> None:
    for txt in ("不再提示", "关闭", "我知道了"):
        btn = page.locator(f"button:has-text('{txt}')")
        if btn.count() > 0 and btn.first.is_visible():
            try:
                btn.first.click(timeout=2000)
                time.sleep(0.5)
            except Exception:
                pass


def _extract_points(text: str) -> str:
    m = re.search(r"([0-9,]+)\s*积分", text)
    return f"当前 {m.group(1)} 积分" if m else ""


def _format_signin_receipt(
    payload: dict[str, Any] | None,
    *,
    mode_label: str,
    pts_after: str,
) -> tuple[bool, str]:
    """解析 /signin 接口 JSON 回执，返回 (ok, 汇总文案)。"""
    if not isinstance(payload, dict):
        return False, ""

    msg = str(payload.get("message") or payload.get("msg") or payload.get("detail") or "").strip()
    data = payload.get("data") if isinstance(payload.get("data"), dict) else payload

    if any(k in msg.lower() for k in _ALREADY_HINTS):
        tail = f"（{pts_after}）" if pts_after else ""
        return True, f"点115 今日已签到{tail}"

    award = data.get("award")
    if award is None:
        award = data.get("points")
    tier = str(data.get("lucky_tier") or data.get("tier") or "").strip().lower()
    tier_cn = _TIER_LABELS.get(tier, "")
    streak = data.get("streak") or data.get("continuous_days") or data.get("days")
    new_bal = data.get("new_balance")
    if new_bal is not None:
        try:
            pts_after = f"当前 {int(new_bal):,} 积分"
        except (TypeError, ValueError):
            pts_after = f"当前 {new_bal} 积分"
    mult = data.get("multiplier")

    if award is not None or data.get("signed") is True or payload.get("ok") is True or payload.get("success") is True:
        parts = [f"点115 {mode_label}成功"]
        if tier_cn:
            if mult is not None:
                try:
                    mv = float(mult)
                    if mv > 1.01:
                        tier_cn = f"{tier_cn} {mv:.1f}x"
                except (TypeError, ValueError):
                    pass
            parts.append(tier_cn)
        if award is not None:
            try:
                val = int(award)
                parts.append(f"{'+' if val >= 0 else ''}{val} 积分")
            except (TypeError, ValueError):
                parts.append(f"变动 {award} 积分")
        if streak:
            parts.append(f"连签 {streak} 天")
        if pts_after:
            parts.append(pts_after)
        return True, " · ".join(parts)

    if msg:
        return False, msg
    return False, ""


def run(ctx: TaskContext) -> TaskResult:
    base_url = str(ctx.config.get("base_url") or "https://m.dian115.com").rstrip("/")
    mode = str(ctx.config.get("signin_mode") or "lucky").strip().lower()
    if mode not in ("lucky", "normal"):
        mode = "lucky"
    mode_label = "运气签到" if mode == "lucky" else "普通签到"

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
        logged_in = ("积分" in body_text or "个人中心" in body_text) and "/login" not in page.url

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

        # 监听 /signin 真实接口返回（同时避免干扰 /signin/calendar）
        signin_resp: dict[str, Any] = {}

        def _on_resp(resp: Any) -> None:
            u = resp.url.lower()
            if resp.request.method.upper() == "POST" and u.rstrip("/").endswith("/signin"):
                signin_resp["status"] = resp.status
                try:
                    signin_resp["json"] = resp.json()
                except Exception:
                    try:
                        signin_resp["text"] = resp.text()[:200]
                    except Exception:
                        pass

        page.on("response", _on_resp)

        # 优先走 SPA 顶部签到入口切换（避免整页重新加载白屏/黑屏），找不到再直接 goto
        signin_url = f"{base_url}/me/signin"
        nav_link = page.locator("a.ed-checkin, a[href='/me/signin']").first
        if nav_link.count() > 0 and nav_link.is_visible():
            ctx.log.info(f"通过站内导航进入点115 签到页（模式={mode_label}）")
            nav_link.click(timeout=5000)
        else:
            ctx.log.info(f"访问点115 签到页: {signin_url}（模式={mode_label}）")
            page.goto(signin_url, wait_until="domcontentloaded", timeout=25000)
            ctx.solvers.turnstile(page, timeout=30.0)

        # 显式等待 Vue SPA 渲染出签到按钮或已签到状态（最长 22s，中途黑屏超时刷新一次）
        target_btn = page.locator(f"button.signin-mode:has-text('{mode_label}'), button:has-text('{mode_label}')").first
        reloaded = False
        wait_deadline = time.monotonic() + 22.0
        page_txt = ""
        while time.monotonic() < wait_deadline:
            _dismiss_popups(page)
            if "/login" in page.url:
                shot = ctx.save_screenshot(page, "dian115_signin_redirect_login")
                return TaskResult.failed("访问点115 签到页跳回登录页，请检查现场截图", screenshot=shot)
            if target_btn.count() > 0 and target_btn.first.is_visible():
                page_txt = page.locator("body").inner_text()
                break
            page_txt = page.locator("body").inner_text()
            if any(h in page_txt.lower() for h in _ALREADY_HINTS):
                break
            if not reloaded and len(page_txt.strip()) < 20 and (wait_deadline - time.monotonic()) < 12.0:
                reloaded = True
                ctx.log.warn("点115 签到页渲染较慢，刷新一次等待组件加载...")
                page.goto(signin_url, wait_until="domcontentloaded", timeout=25000)
                ctx.solvers.turnstile(page, timeout=25.0)
            time.sleep(0.5)

        pts_before = _extract_points(page_txt)

        if target_btn.count() == 0 or not target_btn.first.is_visible():
            if any(h in page_txt.lower() for h in _ALREADY_HINTS):
                return TaskResult.ok(f"点115 今日已签到（{pts_before or '已核实'}）", slot_tag="Camoufox")
            shot = ctx.save_screenshot(page, "dian115_signin_btn_missing")
            return TaskResult.failed(f"点115 签到页未找到「{mode_label}」按钮，请检查页面是否改版", screenshot=shot)

        if target_btn.is_disabled():
            if any(h in page_txt.lower() for h in _ALREADY_HINTS):
                return TaskResult.ok(f"点115 今日已签到（{pts_before or '已核实'}）", slot_tag="Camoufox")
            shot = ctx.save_screenshot(page, "dian115_signin_btn_disabled")
            return TaskResult.failed(f"点115「{mode_label}」按钮不可点击且未见已签到提示", screenshot=shot)

        ctx.log.info(f"点击点115「{mode_label}」按钮...")
        target_btn.click(timeout=5000)

        for _ in range(16):
            time.sleep(0.5)
            if "status" in signin_resp:
                break

        time.sleep(1.2)
        after_txt = page.locator("body").inner_text()
        pts_after = _extract_points(after_txt) or pts_before
        ctx.session.save_from_browser(br)

        if "status" in signin_resp:
            st_code = int(signin_resp["status"])
            payload = signin_resp.get("json")
            ctx.log.info(f"点115 签到接口返回: HTTP {st_code} {str(payload or signin_resp.get('text') or '')[:160]}")
            ok, summary = _format_signin_receipt(payload, mode_label=mode_label, pts_after=pts_after)
            if ok and st_code < 400:
                return TaskResult.ok(summary, slot_tag=f"Camoufox · {mode_label}")
            if st_code == 400 or st_code == 409:
                if ok or any(h in str(payload or "").lower() for h in _ALREADY_HINTS):
                    return TaskResult.ok(summary or f"点115 今日已签到（{pts_after}）", slot_tag="Camoufox")
            shot = ctx.save_screenshot(page, "dian115_signin_api_err")
            return TaskResult.failed(f"点115 签到接口异常 (HTTP {st_code}): {summary or signin_resp.get('text') or ''}", screenshot=shot)

        # 未捕获到接口响应时，严格核对页面状态是否变成已签到或按钮变灰
        if any(h in after_txt.lower() for h in _ALREADY_HINTS) or (
            target_btn.count() > 0 and target_btn.is_disabled()
        ):
            return TaskResult.ok(f"点115 {mode_label}已完成（{pts_after or '已核实'}）", slot_tag=f"Camoufox · {mode_label}")

        shot = ctx.save_screenshot(page, "dian115_signin_unconfirmed")
        return TaskResult.failed(f"点115 点击「{mode_label}」后未收到签到回执（{pts_after}），请检查截图", screenshot=shot)
