"""E-Hentai 每日活跃插件（纯 HTTP 零浏览器开销，UTC 刷新后领 Dawn of a New Day 奖励）。"""

from __future__ import annotations

import re
import time

import httpx

from orbit_sdk import TaskContext, TaskResult

META = {
    "id": "ehentai",
    "name": "E-Hentai 每日活跃",
    "version": "1.1.0",
    "description": "纯 HTTP 请求 E-Hentai 新闻页领取每日 Dawn of a New Day 经验与积分奖励（建议排在北京时间 08:05 后，即 UTC 00:00 刷新后）。",
    "needs_browser": False,
    "default_engine": "http",
    "default_cron": "15 8 * * *",
    "interactive_auth": ["cookie"],
    "extra_deps": [],
    "config_schema": [
        {"key": "news_url", "label": "新闻页地址", "type": "url", "default": "https://e-hentai.org/news.php"},
        {"key": "cookie", "label": "E-Hentai Cookie (ipb_member_id/ipb_pass_hash)", "type": "secret", "required": True},
    ],
}


def parse_news_html(html: str) -> tuple[str, str]:
    """解析 E-Hentai news.php HTML，返回 (status, summary)。

    status 取值：rewarded / active / expired / failed
    """
    low = html.lower()
    if "dawn of a new day" in low:
        m = re.search(r"You gain\s+([^<]+)", html, re.I)
        reward = " ".join(m.group(1).split()).strip() if m else "今日奖励已到账"
        return "rewarded", f"Dawn of a New Day：{reward}"
    if "my home" in low:
        return "active", "已访问 E-Hentai 新闻页（今日已领取或保持活跃）"
    if "log in" in low or "login" in low:
        return "expired", "E-Hentai Cookie 已失效，请重新导入"
    if "ip address has been temporarily banned" in low or "sad panda" in low:
        return "failed", "E-Hentai 出口 IP 受限或临时封禁，请检查代理"
    return "failed", "E-Hentai 返回异常页面（未检测到登录态标识 My Home）"


def run(ctx: TaskContext) -> TaskResult:
    url = str(ctx.config.get("news_url") or "https://e-hentai.org/news.php")
    cookies = ctx.session.load_cookies_dict("e-hentai.org")
    raw = ctx.secrets.get("cookie", "").strip()
    if raw:
        for part in raw.split(";"):
            if "=" in part:
                k, v = part.split("=", 1)
                cookies[k.strip()] = v.strip()

    if not cookies.get("ipb_member_id") or not cookies.get("ipb_pass_hash"):
        return TaskResult.need_action("缺少 E-Hentai 登录 Cookie (ipb_member_id / ipb_pass_hash)", action="cookie", cooldown=True)

    resp: httpx.Response | None = None
    last_exc: Exception | None = None
    for attempt in range(1, 3):
        try:
            resp = ctx.http.get(url, cookies=cookies, headers={"Referer": "https://e-hentai.org/"})
            if resp.status_code >= 500 and attempt < 2:
                time.sleep(2.0)
                continue
            break
        except (httpx.TransportError, httpx.TimeoutException) as exc:
            last_exc = exc
            ctx.close()
            if attempt < 2:
                ctx.log.warn(f"请求 E-Hentai 网络波动（第 {attempt} 次），2s 后重试")
                time.sleep(2.0)

    if resp is None:
        return TaskResult.failed(f"请求 E-Hentai 失败: {type(last_exc).__name__}: {last_exc}")
    if resp.status_code != 200:
        return TaskResult.failed(f"请求 E-Hentai 失败: HTTP {resp.status_code}")

    st, msg = parse_news_html(resp.text)
    if st in ("rewarded", "active"):
        return TaskResult.ok(msg, slot_tag="纯 HTTP")
    if st == "expired":
        return TaskResult.need_action(msg, action="cookie", cooldown=True)
    return TaskResult.failed(msg)
