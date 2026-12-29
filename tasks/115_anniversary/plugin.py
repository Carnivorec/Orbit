"""115生活18周年三重礼插件（好运天天见 + 老乡星期五自动报名，阿里云拼图 + 独立端防互踢扫码）。"""

from __future__ import annotations

import random
import time
from typing import Any

import httpx

from orbit_sdk import TaskContext, TaskResult

META = {
    "id": "115_anniversary",
    "name": "115 周年三重礼",
    "version": "1.3.0",
    "description": "每日报名好运天天见，满 3 天自动一并报名老乡星期五；支持独立 tv 端扫码防互踢、TLS 瞬断重试与总超时预算保护。",
    "needs_browser": True,
    "default_engine": "chromium",
    "default_cron": "15 8 * * *",
    "interactive_auth": ["qr", "cookie"],
    "extra_deps": [],
    "config_schema": [
        {"key": "qr_app", "label": "扫码独立端槽位", "type": "select", "options": ["tv", "wechatmini", "alipaymini", "harmony"], "default": "tv"},
        {"key": "max_captcha_attempts", "label": "拼图最大重试次数", "type": "number", "default": 8},
    ],
}

ACT_DAILY = 1
ACT_FRIDAY = 2
ACT_BASE = "https://act.115.com/api/1.0/web/26.0/lucky_fate"
TIME_BUDGET_SEC = 195.0


def _http_get_json(
    ctx: TaskContext,
    url: str,
    *,
    params: dict[str, str] | None = None,
    headers: dict[str, str] | None = None,
    retries: int = 3,
) -> dict[str, Any]:
    """带 TLS/网络瞬断重试的 GET JSON（重试前重建连接池避免复用半开 TLS 连接）。"""
    last_exc: Exception | None = None
    for attempt in range(1, retries + 1):
        try:
            resp = ctx.http.get(url, params=params, headers=headers)
            if resp.status_code >= 500:
                raise httpx.HTTPStatusError(f"HTTP {resp.status_code}", request=resp.request, response=resp)
            data = resp.json()
            return data if isinstance(data, dict) else {}
        except (httpx.TransportError, httpx.TimeoutException, httpx.HTTPStatusError, OSError) as exc:
            last_exc = exc
            ctx.close()
            if attempt < retries:
                wait_sec = 1.5 * attempt
                ctx.log.warn(f"115 接口请求波动（第 {attempt}/{retries} 次，{type(exc).__name__}），{wait_sec:.1f}s 后重试")
                time.sleep(wait_sec)
    assert last_exc is not None
    raise last_exc


def _fetch_state(ctx: TaskContext, act_id: int) -> tuple[dict[str, Any], dict[str, Any]]:
    headers = {"Referer": "https://115.com/storage/endorse/anniversary?giftView=daily", "Origin": "https://115.com"}
    cur = _http_get_json(ctx, f"{ACT_BASE}/current", params={"act_id": str(act_id)}, headers=headers)
    st = _http_get_json(ctx, f"{ACT_BASE}/user_stats", params={"act_id": str(act_id)}, headers=headers)
    if not st.get("state"):
        if st.get("code") == 99:
            raise PermissionError("会话已失效 (code=99)")
        raise RuntimeError(f"查询活动 {act_id} 状态失败: {st.get('message')}")
    return cur.get("data") or {}, st.get("data") or {}


def _can_join(act_id: int, cur: dict[str, Any], st: dict[str, Any]) -> tuple[bool, str, int]:
    period = cur.get("current") or {}
    pid = int(period.get("id") or 0)
    if not cur.get("enabled") or not pid or cur.get("registration_ended") or st.get("registration_ended"):
        return False, "当前不在报名期", pid
    if st.get("joined"):
        return False, "当期已报名", pid
    qual = st.get("qualification") or {}
    if not qual.get("qualified"):
        done = qual.get("completed_daily_joins", 0)
        req = qual.get("required_daily_joins", 3)
        return False, f"资格未满 ({done}/{req})", pid
    now = int(cur.get("server_time") or time.time())
    end_t = int(period.get("end_time") or 0)
    if act_id == ACT_FRIDAY:
        end_t -= 600
    if now >= end_t:
        return False, "已过截止时间", pid
    return True, "可执行报名", pid


def _submit(
    br: Any,
    ctx: TaskContext,
    act_id: int,
    period_id: int,
    max_attempts: int,
    *,
    deadline: float,
) -> dict[str, Any]:
    for submit_try in range(1, 3):
        remain = deadline - time.monotonic()
        if remain < 12.0:
            raise TimeoutError("临近单次任务时间预算上限")
        verify = ctx.solvers.aliyun_puzzle(br.context, max_attempts=max_attempts, time_budget=remain)
        body = br.post_form(
            f"{ACT_BASE}/lucky_day",
            {"act_id": str(act_id), "period_id": str(period_id), "verify": verify, "captcha_channel": "acc1"},
            headers={"Referer": "https://act.115.com/", "Origin": "https://act.115.com"},
        )
        if body.get("state"):
            return body.get("data") or {}
        if body.get("code") == 0x265D0C0:
            ctx.log.warn(f"验证票据失效（第 {submit_try} 次），重新验证")
            continue
        raise RuntimeError(f"报名失败 (code={body.get('code')}): {body.get('message')}")
    raise RuntimeError("多次提交验证码票据均失效")


def run(ctx: TaskContext) -> TaskResult:
    t0 = time.monotonic()
    deadline = t0 + TIME_BUDGET_SEC

    # 1. 纯 HTTP 验证会话（带 TLS 瞬断重试）
    nav = _http_get_json(ctx, "https://my.115.com/?ct=ajax&ac=nav", headers={"Referer": "https://115.com/"})
    if not nav.get("state") or not (nav.get("data") or {}).get("user_id"):
        return TaskResult.need_action(
            "115 登录会话未建立或已过期，请在面板点「会话急救 → 独立端扫码」恢复（推荐 tv 槽位防互踢）",
            action="qr",
            cooldown=True,
        )
    user_name = str(nav["data"].get("user_name") or nav["data"].get("user_id"))
    ctx.log.info(f"复用已保存 115 会话成功: user={user_name}")

    try:
        cur1, st1 = _fetch_state(ctx, ACT_DAILY)
        cur2, st2 = _fetch_state(ctx, ACT_FRIDAY)
    except PermissionError:
        return TaskResult.need_action("115 活动接口返回未登录 (code=99)，请扫码恢复会话", action="qr", cooldown=True)

    can1, r1, pid1 = _can_join(ACT_DAILY, cur1, st1)
    can2, r2, pid2 = _can_join(ACT_FRIDAY, cur2, st2)
    ctx.log.info(f"好运天天见 (id={pid1}): {r1} | 老乡星期五 (id={pid2}): {r2}")

    if not can1 and not can2:
        idx1 = cur1.get("current", {}).get("index", "?")
        daily_note = f"好运天天见第 {idx1} 期已报名" if st1.get("joined") else f"好运天天见（{r1}）"
        qual2 = st2.get("qualification") or {}
        if st2.get("joined"):
            friday_note = "老乡星期五已报名"
        elif "资格未满" in r2:
            friday_note = f"老乡星期五进度 {qual2.get('completed_daily_joins', 0)}/{qual2.get('required_daily_joins', 3)}"
        else:
            friday_note = f"老乡星期五（{r2}）"
        return TaskResult.ok(f"{daily_note}（纯 HTTP 跳过）；{friday_note}")

    max_att = int(ctx.config.get("max_captcha_attempts") or 8)
    done_notes: list[str] = []
    fail_notes: list[str] = []

    with ctx.browser(engine="chromium") as br:
        if can1:
            try:
                _submit(br, ctx, ACT_DAILY, pid1, max_att, deadline=deadline)
                done_notes.append(f"好运天天见(id={pid1})报名成功")
                br.save_state()
                # 报完好运天天见立刻复查老乡星期五是否刚满 3/3
                if not can2:
                    cur2, st2 = _fetch_state(ctx, ACT_FRIDAY)
                    can2, r2, pid2 = _can_join(ACT_FRIDAY, cur2, st2)
                    if can2:
                        ctx.log.info("好运天天见报名后已解锁老乡星期五资格，顺手一并报名")
            except Exception as exc:
                fail_notes.append(f"好运天天见未完成({exc})")
                ctx.log.warn(f"好运天天见报名失败: {exc}")

        if can2:
            if can1 and done_notes:
                time.sleep(random.uniform(2.5, 4.0))
            try:
                _submit(br, ctx, ACT_FRIDAY, pid2, max_att, deadline=deadline)
                done_notes.append(f"老乡星期五(id={pid2})报名成功")
                br.save_state()
            except Exception as exc:
                fail_notes.append(f"老乡星期五未完成({exc})")
                ctx.log.warn(f"老乡星期五报名失败: {exc}")

    if done_notes and fail_notes:
        return TaskResult.partial("，".join(done_notes) + "；" + "，".join(fail_notes))
    if fail_notes and not done_notes:
        return TaskResult.failed("，".join(fail_notes))

    qual2 = st2.get("qualification") or {}
    extra = (
        f"；老乡星期五进度 {qual2.get('completed_daily_joins', 0)}/{qual2.get('required_daily_joins', 3)}"
        if not can2 and not st2.get("joined")
        else ""
    )
    return TaskResult.ok("，".join(done_notes) + extra)
