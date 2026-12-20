"""统一通知中心：Telegram Bot（支持带截图 sendPhoto）、通用 Webhook 与每日合并晨报。"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import httpx

from .db import OrbitDB, today_str


def should_notify(policy: str, status: str) -> bool:
    if policy == "silent":
        return False
    if policy == "always":
        return True
    if policy == "on_success":
        return status == "ok"
    # 默认 on_fail：失败、超时、需人工介入、部分成功均告警
    return status in ("failed", "need_action", "timeout", "partial")


class NotificationService:
    def __init__(self, db: OrbitDB, *, console_origin: str) -> None:
        self.db = db
        self.console_origin = console_origin.rstrip("/")

    def _send_telegram(self, token: str, chat_id: str, text: str, *, screenshot_path: str = "", proxy_url: str | None = None) -> tuple[bool, str]:
        if not token or not chat_id:
            return False, "Telegram Bot Token 或 Chat ID 未配置"
        base = f"https://api.telegram.org/bot{token}"
        try:
            with httpx.Client(proxy=proxy_url or None, timeout=20.0) as client:
                shot = Path(screenshot_path) if screenshot_path else None
                if shot and shot.exists() and shot.is_file():
                    with shot.open("rb") as fh:
                        resp = client.post(
                            f"{base}/sendPhoto",
                            data={"chat_id": chat_id, "caption": text[:1020]},
                            files={"photo": (shot.name, fh, "image/png")},
                        )
                else:
                    resp = client.post(
                        f"{base}/sendMessage",
                        json={"chat_id": chat_id, "text": text[:4000], "disable_web_page_preview": True},
                    )
                if resp.status_code == 200 and resp.json().get("ok"):
                    return True, "Telegram 推送成功"
                return False, f"Telegram 返回 HTTP {resp.status_code}: {resp.text[:160]}"
        except Exception as exc:
            return False, f"Telegram 发送异常: {exc}"

    def _send_webhook(self, url: str, method: str, payload: dict[str, Any], *, proxy_url: str | None = None) -> tuple[bool, str]:
        if not url:
            return False, "Webhook URL 未配置"
        try:
            with httpx.Client(proxy=proxy_url or None, timeout=15.0) as client:
                if method == "GET":
                    resp = client.get(url, params={"title": payload.get("title", ""), "message": payload.get("message", "")})
                else:
                    resp = client.post(url, json=payload)
                if 200 <= resp.status_code < 300:
                    return True, f"Webhook 推送成功 (HTTP {resp.status_code})"
                return False, f"Webhook 返回 HTTP {resp.status_code}"
        except Exception as exc:
            return False, f"Webhook 发送异常: {exc}"

    def _default_proxy_url(self) -> str | None:
        px = self.db.get_default_proxy()
        return px["url"] if px and px.get("url") else None

    def dispatch_run_notification(
        self,
        *,
        job: dict[str, Any],
        status: str,
        summary: str,
        duration_sec: float,
        screenshot_path: str = "",
    ) -> bool:
        if not should_notify(job.get("notify_policy", "on_fail"), status):
            return False
        cfg = self.db.get_notifications_raw()
        proxy_url = self._default_proxy_url()
        status_zh = {"ok": "成功", "failed": "失败", "need_action": "待人工介入", "timeout": "超时", "partial": "部分成功"}.get(status, status)
        title = f"[Orbit] {job['name']} · {status_zh}"
        lines = [
            title,
            f"结果: {summary}",
            f"耗时: {duration_sec:.1f}s",
        ]
        if status in ("failed", "need_action", "timeout"):
            lines.append(f"控制台处理: {self.console_origin}")
        body_text = "\n".join(lines)

        sent = False
        tg = cfg["telegram"]
        if tg["enabled"] and tg["bot_token"] and tg["chat_id"]:
            shot = screenshot_path if (tg["attach_screenshot"] and status != "ok") else ""
            ok, _ = self._send_telegram(tg["bot_token"], tg["chat_id"], body_text, screenshot_path=shot, proxy_url=proxy_url)
            sent = sent or ok

        wh = cfg["webhook"]
        if wh["enabled"] and wh["url"]:
            ok, _ = self._send_webhook(
                wh["url"],
                wh["method"],
                {"title": title, "status": status, "job": job["name"], "message": summary, "console": self.console_origin},
                proxy_url=proxy_url,
            )
            sent = sent or ok
        return sent

    def send_daily_digest(self, *, force: bool = False) -> tuple[bool, str]:
        cfg = self.db.get_notifications_raw()
        dg = cfg["daily_digest"]
        if not force and not dg["enabled"]:
            return False, "每日汇总未启用"

        jobs = self.db.list_jobs()
        enabled_jobs = [j for j in jobs if j["enabled"]]
        issues = [j for j in enabled_jobs if j["status"] in ("failed", "need_action", "timeout")]
        if not force and dg["only_when_issues"] and not issues:
            return False, "当前无异常且已开启仅异常时汇总"

        ok_cnt = sum(1 for j in enabled_jobs if j["status"] == "ok")
        lines = [
            f"[Orbit 每日晨报 · {today_str()}]",
            f"启用 {len(enabled_jobs)} 项 · 正常 {ok_cnt} · 待处理 {len(issues)}",
            "",
        ]
        for j in enabled_jobs:
            mark = {"ok": "[正常]", "need_action": "[待介入]", "failed": "[失败]", "running": "[运行中]"}.get(j["status"], f"[{j['status']}]")
            lines.append(f"{mark} {j['name']}: {j['summary'][:80]}")
        if issues:
            lines.append("")
            lines.append(f"前往处理: {self.console_origin}")
        text = "\n".join(lines)

        proxy_url = self._default_proxy_url()
        tg = cfg["telegram"]
        if tg["enabled"] and tg["bot_token"] and tg["chat_id"]:
            return self._send_telegram(tg["bot_token"], tg["chat_id"], text, proxy_url=proxy_url)
        wh = cfg["webhook"]
        if wh["enabled"] and wh["url"]:
            return self._send_webhook(wh["url"], wh["method"], {"title": f"Orbit 每日晨报 {today_str()}", "message": text}, proxy_url=proxy_url)
        return False, "尚未启用任何通知渠道（请先配置 Telegram 或 Webhook）"

    def send_test(self, channel: str) -> tuple[bool, str]:
        cfg = self.db.get_notifications_raw()
        proxy_url = self._default_proxy_url()
        if channel == "digest":
            return self.send_daily_digest(force=True)
        if channel == "webhook":
            wh = cfg["webhook"]
            return self._send_webhook(
                wh["url"],
                wh["method"],
                {"title": "Orbit 连通性测试", "message": f"来自 {self.console_origin} 的测试通知"},
                proxy_url=proxy_url,
            )
        tg = cfg["telegram"]
        return self._send_telegram(
            tg["bot_token"],
            tg["chat_id"],
            f"[Orbit] 通知通道测试成功\n控制台地址: {self.console_origin}",
            proxy_url=proxy_url,
        )
