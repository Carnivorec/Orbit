"""子进程沙箱调度引擎、浏览器并发=1互斥队列、APScheduler 与 SSE 实时总线。"""

from __future__ import annotations

import asyncio
import json
import os
import random
import re
import secrets
import shutil
import sys
import time
from collections.abc import AsyncIterator
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import httpx
import psutil
from apscheduler.schedulers.asyncio import AsyncIOScheduler
from apscheduler.triggers.cron import CronTrigger
from apscheduler.triggers.date import DateTrigger

from orbit_sdk.context import SessionStore
from orbit_sdk.solvers import qr_login_115_finish, qr_login_115_poll, qr_login_115_start

from .config import OrbitConfig
from .db import RETRY_LIMIT_PREFIX, OrbitDB, now_str
from .notify import NotificationService
from .plugins import PluginRegistry

CST = timezone(timedelta(hours=8))
RETRY_BACKOFF_SECONDS: tuple[int, ...] = (300, 900, 1800, 3600)
_HTTP_429_RE = re.compile(r"(?:\b(?:http|status)\s*[:=]?\s*429\b|\(429\)|\b429\s+too\s+many)", re.I)
_NON_RETRYABLE_MARKERS = (
    "频率限制",
    "rate limit",
    "too many",
    "尝试次数过多",
    "明确封禁",
    "have been blocked",
    "error 1020",
    "access denied",
)


def _format_delay_label(delay_sec: float) -> str:
    sec = max(1, int(round(delay_sec)))
    if sec < 60:
        return f"{sec} 秒"
    if sec % 60 == 0:
        return f"{sec // 60} 分钟"
    return f"{sec / 60:.1f} 分钟"


def _is_non_retryable_summary(summary: str) -> bool:
    text = summary or ""
    low = text.lower()
    return bool(_HTTP_429_RE.search(text)) or any(marker in low for marker in _NON_RETRYABLE_MARKERS)


class EventBus:
    """轻量进程内 SSE 事件广播总线。"""

    def __init__(self) -> None:
        self._subs: set[asyncio.Queue[dict[str, Any]]] = set()

    def publish(self, event: str, data: dict[str, Any]) -> None:
        msg = {"event": event, "data": data, "ts": now_str()}
        for q in list(self._subs):
            try:
                q.put_nowait(msg)
            except asyncio.QueueFull:
                pass

    async def subscribe(self) -> AsyncIterator[dict[str, Any]]:
        q: asyncio.Queue[dict[str, Any]] = asyncio.Queue(maxsize=200)
        self._subs.add(q)
        try:
            while True:
                yield await q.get()
        finally:
            self._subs.discard(q)


class OrbitEngine:
    def __init__(
        self,
        *,
        config: OrbitConfig,
        db: OrbitDB,
        plugins: PluginRegistry,
        notifier: NotificationService,
    ) -> None:
        self.config = config
        self.db = db
        self.plugins = plugins
        self.notifier = notifier
        self.bus = EventBus()
        self.scheduler = AsyncIOScheduler(timezone=config.timezone)
        self._browser_sem = asyncio.Semaphore(config.browser_max_concurrency)
        self._active_browser: dict[str, Any] | None = None
        self._queued_browsers: list[dict[str, str]] = []
        self._running_jobs: set[str] = set()
        self._qr_sessions: dict[str, dict[str, Any]] = {}
        self._bg_tasks: set[asyncio.Task[Any]] = set()
        self.retry_backoff_seconds: tuple[float, ...] = RETRY_BACKOFF_SECONDS

    def start(self) -> None:
        self.sync_schedules()
        if not self.scheduler.running:
            self.scheduler.start()

    def stop(self) -> None:
        if self.scheduler.running:
            self.scheduler.shutdown(wait=False)

    def get_queue_snapshot(self) -> dict[str, Any]:
        ab = self._active_browser
        return {
            "max_concurrency": self.config.browser_max_concurrency,
            "active_job_id": ab["job_id"] if ab else None,
            "active_job_name": ab["job_name"] if ab else None,
            "active_engine": ab["engine"] if ab else None,
            "active_started_at": ab["started_at"] if ab else None,
            "queued_jobs": list(self._queued_browsers),
        }

    def get_host_memory(self) -> dict[str, int]:
        vm = psutil.virtual_memory()
        proc = psutil.Process(os.getpid())
        return {
            "used_mb": int(vm.used / (1024 * 1024)),
            "total_mb": int(vm.total / (1024 * 1024)),
            "orbit_mb": int(proc.memory_info().rss / (1024 * 1024)),
        }

    def get_retry_run_map(self) -> dict[str, str]:
        out: dict[str, str] = {}
        if not self.scheduler.running:
            return out
        for sj in self.scheduler.get_jobs():
            if sj.id.startswith("retry:") and sj.next_run_time:
                jid = sj.id[6:]
                out[jid] = sj.next_run_time.strftime("%Y-%m-%d %H:%M:%S")
        return out

    def get_next_run_map(self) -> dict[str, str]:
        out: dict[str, str] = {}
        if not self.scheduler.running:
            return out
        earliest: dict[str, datetime] = {}
        for sj in self.scheduler.get_jobs():
            if not sj.next_run_time:
                continue
            if sj.id.startswith("job:"):
                jid = sj.id[4:]
            elif sj.id.startswith("retry:"):
                jid = sj.id[6:]
            else:
                continue
            prev = earliest.get(jid)
            if prev is None or sj.next_run_time.timestamp() < prev.timestamp():
                earliest[jid] = sj.next_run_time
        for jid, dt in earliest.items():
            out[jid] = dt.strftime("%Y-%m-%d %H:%M:%S")
        return out

    def cancel_retry(self, job_id: str) -> None:
        if not self.scheduler.running:
            return
        try:
            if self.scheduler.get_job(f"retry:{job_id}") is not None:
                self.scheduler.remove_job(f"retry:{job_id}")
        except Exception:
            pass

    def sync_schedules(self) -> None:
        for sj in list(self.scheduler.get_jobs()):
            if sj.id.startswith("job:") or sj.id == "system:daily_digest":
                self.scheduler.remove_job(sj.id)

        active_jobs: dict[str, dict[str, Any]] = {}
        cron_next_ts: dict[str, float] = {}
        for job in self.db.list_jobs():
            active_jobs[job["id"]] = job
            if not job["enabled"] or job.get("cooldown_reason"):
                continue
            try:
                trigger = CronTrigger.from_crontab(job["cron"], timezone=self.config.timezone)
                added = self.scheduler.add_job(
                    self._scheduled_fire,
                    trigger=trigger,
                    id=f"job:{job['id']}",
                    kwargs={"job_id": job["id"]},
                    replace_existing=True,
                    max_instances=1,
                )
                if added and added.next_run_time:
                    cron_next_ts[job["id"]] = added.next_run_time.timestamp()
            except Exception:
                continue

        # 清理已失效（已删除/停用/冷却/已重置或达到失败上限/晚于下次正常 Cron）的挂起重试任务
        for sj in list(self.scheduler.get_jobs()):
            if not sj.id.startswith("retry:"):
                continue
            jid = sj.id[6:]
            j = active_jobs.get(jid)
            failures = int(j.get("consecutive_failures") or 0) if j else 0
            limit = int(j.get("max_retries") or 1) if j else 1
            if (
                not j
                or not j["enabled"]
                or j.get("cooldown_reason")
                or failures <= 0
                or failures >= limit
                or not sj.next_run_time
                or (jid in cron_next_ts and sj.next_run_time.timestamp() >= cron_next_ts[jid])
            ):
                try:
                    self.scheduler.remove_job(sj.id)
                except Exception:
                    pass

        # 注册每日合并晨报任务
        notify_cfg = self.db.get_notifications_raw()
        dg = notify_cfg["daily_digest"]
        if dg["enabled"] and ":" in dg["time"]:
            try:
                hh, mm = dg["time"].split(":", 1)
                self.scheduler.add_job(
                    self._run_daily_digest,
                    trigger=CronTrigger(hour=int(hh), minute=int(mm), timezone=self.config.timezone),
                    id="system:daily_digest",
                    replace_existing=True,
                )
            except Exception:
                pass

    async def _run_daily_digest(self) -> None:
        await asyncio.to_thread(self.notifier.send_daily_digest, force=False)

    async def _scheduled_fire(self, job_id: str) -> None:
        job = self.db.get_job(job_id)
        if not job or not job["enabled"] or job.get("cooldown_reason"):
            return
        delay_max = int(job.get("random_delay_sec") or 0)
        if delay_max > 0:
            await asyncio.sleep(random.randint(0, delay_max))
            # 延迟期间可能已有手动执行触发冷却。
            job = self.db.get_job(job_id)
            if not job or not job["enabled"] or job.get("cooldown_reason"):
                return
        self.trigger_job(job_id, trigger="cron")

    async def _retry_fire(self, job_id: str) -> None:
        job = self.db.get_job(job_id)
        if not job:
            return
        failures = int(job.get("consecutive_failures") or 0)
        limit = int(job.get("max_retries") or 1)
        if (
            not job["enabled"]
            or job.get("cooldown_reason")
            or failures <= 0
            or failures >= limit
            or job_id in self._running_jobs
        ):
            return
        self.trigger_job(job_id, trigger="retry")

    def _schedule_retry(self, job_id: str, failures: int) -> tuple[str | None, float]:
        if not self.scheduler.running or not self.retry_backoff_seconds:
            return None, 0.0
        idx = min(max(0, failures - 1), len(self.retry_backoff_seconds) - 1)
        delay = float(self.retry_backoff_seconds[idx])
        run_at = datetime.now(tz=CST) + timedelta(seconds=delay)
        cron_job = self.scheduler.get_job(f"job:{job_id}")
        if cron_job and cron_job.next_run_time and run_at.timestamp() >= cron_job.next_run_time.timestamp():
            return None, 0.0
        added = self.scheduler.add_job(
            self._retry_fire,
            trigger=DateTrigger(run_date=run_at, timezone=self.config.timezone),
            id=f"retry:{job_id}",
            kwargs={"job_id": job_id},
            replace_existing=True,
            max_instances=1,
        )
        planned = added.next_run_time if added and added.next_run_time else run_at
        return planned.strftime("%Y-%m-%d %H:%M:%S"), delay

    def trigger_job(self, job_id: str, *, trigger: str = "manual") -> dict[str, Any]:
        job = self.db.get_job(job_id)
        if not job:
            raise KeyError(f"未找到任务实例: {job_id}")
        if job.get("cooldown_reason"):
            raise ValueError("任务已暂停冷却，请先在实例详情恢复调度或完成会话急救")
        plugin = self.plugins.get(job["plugin_id"])
        if not plugin:
            raise KeyError(f"未找到插件模板: {job['plugin_id']}")
        if job_id in self._running_jobs:
            return {"run_id": job["latest_run_id"], "queued": True, "position": 0}

        self.cancel_retry(job_id)
        self._running_jobs.add(job_id)
        run_id = self.db.create_run(job_id=job_id, trigger=trigger)
        queued = False
        pos = 0
        if plugin.needs_browser and self._active_browser is not None:
            queued = True
            self._queued_browsers.append({"id": job_id, "name": job["name"]})
            pos = len(self._queued_browsers)
            self.bus.publish("queue_updated", self.get_queue_snapshot())

        task = asyncio.create_task(self._execute_job(job_id, run_id, plugin.id, trigger=trigger))
        self._bg_tasks.add(task)
        task.add_done_callback(self._bg_tasks.discard)
        return {"run_id": run_id, "queued": queued, "position": pos}

    async def _execute_job(self, job_id: str, run_id: str, plugin_id: str, *, trigger: str = "manual") -> None:
        t0 = time.monotonic()
        logs: list[str] = []
        job = self.db.get_job(job_id)
        plugin = self.plugins.get(plugin_id)
        if not job or not plugin:
            self._running_jobs.discard(job_id)
            return

        acquired_browser = False
        try:
            if plugin.needs_browser:
                await self._browser_sem.acquire()
                acquired_browser = True
                self._queued_browsers = [q for q in self._queued_browsers if q["id"] != job_id]
                self._active_browser = {
                    "job_id": job_id,
                    "job_name": job["name"],
                    "engine": plugin.default_engine,
                    "started_at": datetime.now(tz=CST).isoformat(timespec="seconds"),
                }
                self.bus.publish("queue_updated", self.get_queue_snapshot())

            self.bus.publish("run_started", {"job_id": job_id, "run_id": run_id})

            proxy = self.db.get_proxy(job["proxy_id"]) or self.db.get_default_proxy()
            secrets_map = self.db.get_job_secrets(job_id)
            session_dir = self.config.sessions_dir / job_id
            payload = {
                "entry_path": str(plugin.entry_path),
                "job_id": job_id,
                "job_name": job["name"],
                "plugin_id": plugin.id,
                "run_id": run_id,
                "config": job["config"],
                "secrets": secrets_map,
                "proxy_url": proxy["url"] or None,
                "proxy_name": proxy["name"],
                "session_dir": str(session_dir),
                "screenshots_dir": str(self.config.screenshots_dir),
                "default_engine": plugin.default_engine,
            }

            cmd = self._build_worker_cmd(plugin.extra_deps)
            env = dict(os.environ)
            src_root = str(Path(__file__).resolve().parents[1])
            env["PYTHONPATH"] = src_root + (os.pathsep + env["PYTHONPATH"] if env.get("PYTHONPATH") else "")
            env["PYTHONIOENCODING"] = "utf-8"

            proc = await asyncio.create_subprocess_exec(
                *cmd,
                stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
                env=env,
            )
            assert proc.stdin and proc.stdout and proc.stderr
            proc.stdin.write(json.dumps(payload, ensure_ascii=False).encode("utf-8"))
            await proc.stdin.drain()
            proc.stdin.close()

            result_obj: dict[str, Any] | None = None

            async def _read_stdout() -> None:
                nonlocal result_obj
                assert proc.stdout is not None
                while True:
                    raw_line = await proc.stdout.readline()
                    if not raw_line:
                        break
                    text = raw_line.decode("utf-8", errors="replace").strip()
                    if not text:
                        continue
                    try:
                        evt = json.loads(text)
                    except json.JSONDecodeError:
                        logs.append(text)
                        self.bus.publish("run_log", {"job_id": job_id, "run_id": run_id, "line": text})
                        continue
                    if evt.get("type") == "log":
                        ln = str(evt.get("line") or "")
                        logs.append(ln)
                        self.bus.publish("run_log", {"job_id": job_id, "run_id": run_id, "line": ln})
                    elif evt.get("type") == "result":
                        result_obj = evt.get("result")

            try:
                await asyncio.wait_for(_read_stdout(), timeout=self.config.task_timeout_sec)
                await asyncio.wait_for(proc.wait(), timeout=15)
            except TimeoutError:
                self._kill_process_tree(proc.pid)
                logs.append(f"{now_str()[11:]} [ERROR] 任务执行超过 {self.config.task_timeout_sec}s，已强制终止子进程释放内存")
                result_obj = {
                    "status": "timeout",
                    "summary": f"执行超过 {self.config.task_timeout_sec} 秒被强制中止",
                    "screenshot": None,
                    "cooldown": False,
                }

            stderr_bytes = await proc.stderr.read()
            if stderr_bytes:
                for line in stderr_bytes.decode("utf-8", errors="replace").strip().splitlines()[-8:]:
                    logs.append(f"{now_str()[11:]} [STDERR] {line}")

            if result_obj is None:
                result_obj = {
                    "status": "failed",
                    "summary": f"子进程异常退出 (exit={proc.returncode})",
                    "screenshot": None,
                    "cooldown": False,
                }

            dur = round(time.monotonic() - t0, 2)
            st = str(result_obj.get("status") or "failed")
            summary = str(result_obj.get("summary") or "执行结束")
            shot = str(result_obj.get("screenshot") or "")
            slot_tag = result_obj.get("slot_tag")

            cooldown_reason = self.db.finish_run(
                run_id=run_id,
                job_id=job_id,
                status=st,
                duration_sec=dur,
                summary=summary,
                logs=logs,
                screenshot_path=shot,
                cooldown_reason=summary if result_obj.get("cooldown") else None,
                slot_tag=slot_tag,
                notified=False,
            )

            latest_job = self.db.get_job(job_id)
            if latest_job is None:
                self.cancel_retry(job_id)
                self.bus.publish("run_finished", {"job_id": job_id, "run_id": run_id, "status": st, "summary": summary})
                return

            retry_at: str | None = None
            logs_updated = False
            failures = int(latest_job.get("consecutive_failures") or 0)
            max_retries = int(latest_job.get("max_retries") or 1)
            if st in ("ok", "partial") or cooldown_reason:
                self.cancel_retry(job_id)
            elif (
                trigger in ("cron", "retry")
                and st in ("failed", "timeout")
                and latest_job.get("enabled")
                and 0 < failures < max_retries
            ):
                if _is_non_retryable_summary(summary):
                    line = f"{now_str()[11:]} [WARN] 命中频率限制或明确封禁信号，跳过本轮自动重试（失败 {failures}/{max_retries}）"
                    logs.append(line)
                    logs_updated = True
                    self.bus.publish("run_log", {"job_id": job_id, "run_id": run_id, "line": line})
                else:
                    retry_at, delay_sec = self._schedule_retry(job_id, failures)
                    if retry_at:
                        delay_label = _format_delay_label(delay_sec)
                        line = (
                            f"{now_str()[11:]} [INFO] 将在 {delay_label} 后自动重试"
                            f"（第 {failures}/{max_retries} 次失败，计划 {retry_at[11:16]}）"
                        )
                        logs.append(line)
                        logs_updated = True
                        self.bus.publish("run_log", {"job_id": job_id, "run_id": run_id, "line": line})

            notified = False
            if retry_at is None:
                notify_summary = (
                    cooldown_reason
                    if cooldown_reason and cooldown_reason.startswith(RETRY_LIMIT_PREFIX)
                    else summary
                )
                notified = await asyncio.to_thread(
                    self.notifier.dispatch_run_notification,
                    job=latest_job,
                    status=st,
                    summary=notify_summary,
                    duration_sec=dur,
                    screenshot_path=shot,
                )

            if logs_updated or notified:
                self.db.update_run_post_actions(
                    run_id,
                    logs=logs if logs_updated else None,
                    notified=True if notified else None,
                )

            if cooldown_reason:
                self.sync_schedules()
            self.bus.publish("run_finished", {"job_id": job_id, "run_id": run_id, "status": st, "summary": summary})
            self.bus.publish("job_updated", {"job_id": job_id})
        finally:
            self._running_jobs.discard(job_id)
            if acquired_browser:
                self._active_browser = None
                self._browser_sem.release()
                self.bus.publish("queue_updated", self.get_queue_snapshot())

    def _build_worker_cmd(self, extra_deps: list[str]) -> list[str]:
        if extra_deps and shutil.which("uv"):
            cmd = ["uv", "run", "--no-project", "--cache-dir", str(self.config.uv_cache_dir)]
            for dep in extra_deps:
                cmd.extend(["--with", dep])
            cmd.extend(["python", "-m", "orbit.worker_entry"])
            return cmd
        return [sys.executable, "-m", "orbit.worker_entry"]

    @staticmethod
    def _kill_process_tree(pid: int) -> None:
        try:
            parent = psutil.Process(pid)
            for child in parent.children(recursive=True):
                try:
                    child.kill()
                except Exception:
                    pass
            parent.kill()
        except Exception:
            pass

    # ---------- Proxy Connectivity Probe ----------
    async def probe_proxy(self, proxy_id: str) -> dict[str, Any]:
        px = self.db.get_proxy(proxy_id)
        if not px:
            raise KeyError("未找到指定代理")
        url = px["url"] or None

        def _do_probe() -> tuple[int | None, str, str, str]:
            t0 = time.monotonic()
            try:
                with httpx.Client(proxy=url, timeout=12.0, follow_redirects=True) as client:
                    r = client.get("https://ipwho.is/")
                    ms = int((time.monotonic() - t0) * 1000)
                    if r.status_code == 200:
                        d = r.json()
                        ip = str(d.get("ip") or "")
                        loc = " · ".join(x for x in (d.get("country"), d.get("city")) if x)
                        if ip:
                            return ms, ip, loc or "连通正常", "ok"
                    r2 = client.get("https://api.ipify.org?format=json")
                    ms = int((time.monotonic() - t0) * 1000)
                    if r2.status_code == 200:
                        return ms, str(r2.json().get("ip") or ""), "连通正常", "ok"
                    return ms, "", f"HTTP {r2.status_code}", "failed"
            except Exception as exc:
                return None, "", f"连通失败: {type(exc).__name__}", "failed"

        ms, ip, loc, status = await asyncio.to_thread(_do_probe)
        updated = self.db.update_proxy_probe(proxy_id, latency_ms=ms, exit_ip=ip, location=loc, status=status)
        assert updated is not None
        return updated

    # ---------- Interactive Rescue (QR / 2FA / Cookie) ----------
    async def start_qr_rescue(self, job_id: str, *, app: str = "tv") -> dict[str, Any]:
        job = self.db.get_job(job_id)
        if not job:
            raise KeyError("未找到任务实例")
        plugin = self.plugins.get(job["plugin_id"])
        if not plugin or "qr" not in plugin.interactive_auth:
            raise ValueError("该任务插件不支持扫码登录")
        px = self.db.get_proxy(job["proxy_id"]) or self.db.get_default_proxy()
        res = await asyncio.to_thread(qr_login_115_start, app=app, proxy_url=px["url"] or None)
        sid = secrets.token_urlsafe(12)
        self._qr_sessions[sid] = {
            "job_id": job_id,
            "app": res["app"],
            "uid": res["uid"],
            "time": res["time"],
            "sign": res["sign"],
            "proxy_url": px["url"] or None,
            "exp": time.time() + res["expires_in_sec"],
        }
        return {
            "session_id": sid,
            "qr_image_data_url": res["qr_image_data_url"],
            "app": res["app"],
            "expires_in_sec": res["expires_in_sec"],
        }

    async def poll_qr_rescue(self, job_id: str, session_id: str) -> dict[str, Any]:
        sess = self._qr_sessions.get(session_id)
        if not sess or sess["job_id"] != job_id or sess["exp"] < time.time():
            self._qr_sessions.pop(session_id, None)
            return {"status": "expired", "message": "二维码已过期，请重新生成"}

        status = await asyncio.to_thread(
            qr_login_115_poll,
            uid=sess["uid"],
            ts=sess["time"],
            sign=sess["sign"],
            proxy_url=sess["proxy_url"],
        )
        if status == "confirmed":
            try:
                fin = await asyncio.to_thread(
                    qr_login_115_finish,
                    uid=sess["uid"],
                    app=sess["app"],
                    proxy_url=sess["proxy_url"],
                )
                store = SessionStore(self.config.sessions_dir / job_id)
                store.save_cookies_dict(fin["cookies"], domain=".115.com")
                store.clear_browser_profile()
                self.db.update_job(
                    job_id,
                    {
                        "status": "ok",
                        "reset_failures": True,
                        "slot_tag": fin["slot_tag"],
                        "summary": f"已通过独立端 ({fin['slot_tag']}) 扫码恢复会话",
                    },
                )
                self.sync_schedules()
                self.bus.publish("job_updated", {"job_id": job_id})
                self._qr_sessions.pop(session_id, None)
                return {"status": "confirmed", "message": f"登录成功 ({fin['slot_tag']})"}
            except Exception as exc:
                self._qr_sessions.pop(session_id, None)
                return {"status": "error", "message": str(exc)}
        if status in ("expired", "canceled"):
            self._qr_sessions.pop(session_id, None)
        return {"status": status}

    def rescue_cookie(self, job_id: str, cookie_str: str, *, domain: str | None = None) -> dict[str, Any]:
        job = self.db.get_job(job_id)
        if not job:
            raise KeyError("未找到任务实例")
        raw = cookie_str.strip()
        if raw.lower().startswith("cookie:"):
            raw = raw.split(":", 1)[1].strip()
        cookies: dict[str, str] = {}
        for part in raw.split(";"):
            part = part.strip()
            if "=" in part:
                k, v = part.split("=", 1)
                if k.strip():
                    cookies[k.strip()] = v.strip()
        if not cookies:
            raise ValueError("未解析到有效 Cookie 键值对")

        default_domains = {
            "115_anniversary": ".115.com",
            "nodeseek": "www.nodeseek.com",
            "dian115": ".dian115.com",
            "hhpt": ".hhanclub.top",
            "ehentai": ".e-hentai.org",
            "tieba": ".baidu.com",
            "acgrip": ".acgrip.com",
        }
        dom = domain or default_domains.get(job["plugin_id"]) or ".example.com"
        cfg_url = job["config"].get("site_url") or job["config"].get("base_url")
        if not domain and job["plugin_id"] in ("nexusphp_pt", "acgrip") and cfg_url:
            from urllib.parse import urlsplit

            host = urlsplit(str(cfg_url)).hostname
            if host:
                dom = "." + host.lstrip(".")

        store = SessionStore(self.config.sessions_dir / job_id)
        store.save_cookies_dict(cookies, domain=dom)
        store.clear_browser_profile()
        updated = self.db.update_job(
            job_id,
            {
                "status": "ok",
                "reset_failures": True,
                "slot_tag": "Cookie 已导入",
                "summary": f"已手动导入 {len(cookies)} 条 Cookie 并解除冷却",
                "secrets": {"cookie": raw},
            },
        )
        self.sync_schedules()
        self.bus.publish("job_updated", {"job_id": job_id})
        assert updated is not None
        return updated

    def rescue_2fa_code(self, job_id: str, code: str) -> dict[str, Any]:
        job = self.db.get_job(job_id)
        if not job:
            raise KeyError("未找到任务实例")
        plugin = self.plugins.get(job["plugin_id"])
        if not plugin or "2fa" not in plugin.interactive_auth:
            raise ValueError("该任务插件不支持一次性验证码急救")
        clean = code.strip()
        if len(clean) < 4:
            raise ValueError("请输入有效验证码")
        store = SessionStore(self.config.sessions_dir / job_id)
        store.set_kv("pending_2fa_code", {"code": clean, "ts": time.time()})
        updated = self.db.update_job(
            job_id,
            {
                "status": "ok",
                "reset_failures": True,
                "summary": "已录入一次性 2FA 验证码并解除冷却，可点击立即执行",
            },
        )
        self.sync_schedules()
        self.bus.publish("job_updated", {"job_id": job_id})
        assert updated is not None
        return updated
