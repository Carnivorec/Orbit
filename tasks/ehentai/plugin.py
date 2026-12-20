"""E-Hentai 每日活跃插件（原 QD 任务迁移，纯 HTTP 零浏览器开销）。"""

from __future__ import annotations

import re

from orbit_sdk import TaskContext, TaskResult

META = {
    "id": "ehentai",
    "name": "E-Hentai 每日活跃",
    "version": "1.0.0",
    "description": "纯 HTTP 请求 E-Hentai 新闻页领取每日 Dawn of a New Day 经验与积分奖励。",
    "needs_browser": False,
    "default_engine": "http",
    "default_cron": "35 6 * * *",
    "interactive_auth": ["cookie"],
    "extra_deps": [],
    "config_schema": [
        {"key": "news_url", "label": "新闻页地址", "type": "url", "default": "https://e-hentai.org/news.php"},
        {"key": "cookie", "label": "E-Hentai Cookie (ipb_member_id/ipb_pass_hash)", "type": "secret", "required": True},
    ],
}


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

    resp = ctx.http.get(url, cookies=cookies, headers={"Referer": "https://e-hentai.org/"})
    if resp.status_code != 200:
        return TaskResult.failed(f"请求 E-Hentai 失败: HTTP {resp.status_code}")

    html = resp.text
    if "Dawn of a New Day" in html:
        m = re.search(r"You gain\s*([^<]+)", html, re.I)
        reward = m.group(1).strip() if m else "今日奖励已到账"
        return TaskResult.ok(f"Dawn of a New Day：{reward}", slot_tag="纯 HTTP")
    if "Log In" in html and "My Home" not in html:
        return TaskResult.need_action("E-Hentai Cookie 已失效，请重新导入", action="cookie", cooldown=True)
    return TaskResult.ok("已访问 E-Hentai 新闻页（今日已领取或保持活跃）", slot_tag="纯 HTTP")
