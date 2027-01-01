"""SQLite (WAL) 数据持久化层：任务实例、执行历史、代理池、Passkey、会话与审计。"""

from __future__ import annotations

import json
import secrets
import sqlite3
import threading
import time
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from .vault import SecretVault

CST = timezone(timedelta(hours=8))
RETRY_LIMIT_PREFIX = "连续失败已达上限"


def _clamp_retries(value: int) -> int:
    return max(1, min(99, int(value)))


def now_str() -> str:
    return datetime.now(tz=CST).strftime("%Y-%m-%d %H:%M:%S")


def today_str() -> str:
    return datetime.now(tz=CST).strftime("%Y-%m-%d")


SCHEMA_SQL = """
PRAGMA journal_mode=WAL;
PRAGMA foreign_keys=ON;

CREATE TABLE IF NOT EXISTS kv (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS passkeys (
    credential_id TEXT PRIMARY KEY,
    public_key BLOB NOT NULL,
    sign_count INTEGER NOT NULL DEFAULT 0,
    transports TEXT NOT NULL DEFAULT '[]',
    label TEXT NOT NULL,
    device TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    last_used_at TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    created_at REAL NOT NULL,
    expires_at REAL NOT NULL,
    ip TEXT NOT NULL DEFAULT '',
    user_agent TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS auth_tokens (
    token_hash TEXT PRIMARY KEY,
    purpose TEXT NOT NULL,
    created_at REAL NOT NULL,
    expires_at REAL NOT NULL,
    used INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS proxies (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    url_enc TEXT NOT NULL DEFAULT '',
    protocol TEXT NOT NULL DEFAULT 'http',
    builtin INTEGER NOT NULL DEFAULT 0,
    is_default INTEGER NOT NULL DEFAULT 0,
    last_latency_ms INTEGER,
    last_exit_ip TEXT NOT NULL DEFAULT '',
    last_location TEXT NOT NULL DEFAULT '',
    last_checked_at TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'unknown'
);

CREATE TABLE IF NOT EXISTS jobs (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    plugin_id TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'ok',
    cron TEXT NOT NULL DEFAULT '0 8 * * *',
    random_delay_sec INTEGER NOT NULL DEFAULT 300,
    max_retries INTEGER NOT NULL DEFAULT 5,
    consecutive_failures INTEGER NOT NULL DEFAULT 0,
    proxy_id TEXT NOT NULL DEFAULT 'direct',
    notify_policy TEXT NOT NULL DEFAULT 'on_fail',
    slot_tag TEXT NOT NULL DEFAULT '',
    cooldown_reason TEXT,
    config_json TEXT NOT NULL DEFAULT '{}',
    secrets_enc TEXT NOT NULL DEFAULT '',
    last_run_at TEXT NOT NULL DEFAULT '',
    last_duration_sec REAL NOT NULL DEFAULT 0,
    summary TEXT NOT NULL DEFAULT '',
    latest_run_id TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS runs (
    id TEXT PRIMARY KEY,
    job_id TEXT NOT NULL,
    trigger TEXT NOT NULL DEFAULT 'manual',
    status TEXT NOT NULL,
    run_date TEXT NOT NULL,
    started_at TEXT NOT NULL,
    finished_at TEXT NOT NULL DEFAULT '',
    duration_sec REAL NOT NULL DEFAULT 0,
    summary TEXT NOT NULL DEFAULT '',
    logs_json TEXT NOT NULL DEFAULT '[]',
    screenshot_path TEXT NOT NULL DEFAULT '',
    notified INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_runs_job_started ON runs(job_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_runs_job_date ON runs(job_id, run_date);

CREATE TABLE IF NOT EXISTS audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts TEXT NOT NULL,
    action TEXT NOT NULL,
    ip TEXT NOT NULL DEFAULT '',
    ok INTEGER NOT NULL DEFAULT 1,
    detail TEXT NOT NULL DEFAULT '{}'
);
"""


class OrbitDB:
    def __init__(self, db_path: Path, vault: SecretVault) -> None:
        self.db_path = db_path
        self.vault = vault
        self._lock = threading.RLock()
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._init_schema()

    def _connect(self) -> sqlite3.Connection:
        con = sqlite3.connect(str(self.db_path), timeout=20.0, check_same_thread=False)
        con.row_factory = sqlite3.Row
        con.execute("PRAGMA foreign_keys=ON")
        return con

    @contextmanager
    def tx(self) -> Iterator[sqlite3.Connection]:
        with self._lock:
            con = self._connect()
            try:
                yield con
                con.commit()
            except Exception:
                con.rollback()
                raise
            finally:
                con.close()

    def _init_schema(self) -> None:
        with self.tx() as con:
            con.executescript(SCHEMA_SQL)
            columns = {row["name"] for row in con.execute("PRAGMA table_info(jobs)")}
            if "max_retries" not in columns:
                con.execute("ALTER TABLE jobs ADD COLUMN max_retries INTEGER NOT NULL DEFAULT 5")
            if "consecutive_failures" not in columns:
                con.execute("ALTER TABLE jobs ADD COLUMN consecutive_failures INTEGER NOT NULL DEFAULT 0")
            # 确保内置直连代理存在
            row = con.execute("SELECT id FROM proxies WHERE id='direct'").fetchone()
            if row is None:
                has_default = con.execute("SELECT 1 FROM proxies WHERE is_default=1").fetchone()
                con.execute(
                    """INSERT INTO proxies (id, name, url_enc, protocol, builtin, is_default, status)
                       VALUES ('direct', '直连', '', 'direct', 1, ?, 'ok')""",
                    (0 if has_default else 1,),
                )
            # 初始化默认通知设置
            if con.execute("SELECT 1 FROM kv WHERE key='notifications'").fetchone() is None:
                default_notify = {
                    "telegram": {
                        "enabled": False,
                        "bot_token_enc": "",
                        "chat_id": "",
                        "attach_screenshot": True,
                    },
                    "webhook": {"enabled": False, "url": "", "method": "POST"},
                    "daily_digest": {"enabled": True, "time": "11:05", "only_when_issues": False},
                }
                con.execute(
                    "INSERT INTO kv (key, value, updated_at) VALUES ('notifications', ?, ?)",
                    (json.dumps(default_notify, ensure_ascii=False), time.time()),
                )

    # ---------- KV ----------
    def kv_get(self, key: str, default: Any = None) -> Any:
        with self.tx() as con:
            row = con.execute("SELECT value FROM kv WHERE key=?", (key,)).fetchone()
            if not row:
                return default
            try:
                return json.loads(row["value"])
            except json.JSONDecodeError:
                return row["value"]

    def kv_set(self, key: str, value: Any) -> None:
        with self.tx() as con:
            con.execute(
                "INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?) "
                "ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at",
                (key, json.dumps(value, ensure_ascii=False), time.time()),
            )

    # ---------- Audit ----------
    def audit(self, action: str, *, ip: str = "", ok: bool = True, detail: dict[str, Any] | None = None) -> None:
        with self.tx() as con:
            con.execute(
                "INSERT INTO audit_log (ts, action, ip, ok, detail) VALUES (?, ?, ?, ?, ?)",
                (now_str(), action, ip, 1 if ok else 0, json.dumps(detail or {}, ensure_ascii=False)),
            )

    # ---------- Proxies ----------
    def list_proxies(self) -> list[dict[str, Any]]:
        with self.tx() as con:
            rows = con.execute("SELECT * FROM proxies ORDER BY builtin DESC, is_default DESC, name ASC").fetchall()
        out = []
        for r in rows:
            url = self.vault.decrypt_str(r["url_enc"]) if r["url_enc"] else ""
            out.append(
                {
                    "id": r["id"],
                    "name": r["name"],
                    "url": url,
                    "protocol": r["protocol"],
                    "builtin": bool(r["builtin"]),
                    "is_default": bool(r["is_default"]),
                    "last_latency_ms": r["last_latency_ms"],
                    "last_exit_ip": r["last_exit_ip"],
                    "last_location": r["last_location"],
                    "last_checked_at": r["last_checked_at"],
                    "status": r["status"],
                }
            )
        return out

    def get_proxy(self, proxy_id: str) -> dict[str, Any] | None:
        for p in self.list_proxies():
            if p["id"] == proxy_id:
                return p
        return None

    def get_default_proxy(self) -> dict[str, Any]:
        proxies = self.list_proxies()
        for p in proxies:
            if p["is_default"]:
                return p
        return proxies[0]

    def create_proxy(self, *, name: str, url: str, is_default: bool = False) -> dict[str, Any]:
        pid = f"proxy-{secrets.token_hex(4)}"
        proto = "socks5" if url.lower().startswith("socks5") else "https" if url.lower().startswith("https") else "http"
        enc = self.vault.encrypt_str(url.strip()) if url.strip() else ""
        with self.tx() as con:
            if is_default:
                con.execute("UPDATE proxies SET is_default=0")
            con.execute(
                """INSERT INTO proxies (id, name, url_enc, protocol, builtin, is_default, status)
                   VALUES (?, ?, ?, ?, 0, ?, 'unknown')""",
                (pid, name.strip(), enc, proto, 1 if is_default else 0),
            )
        return self.get_proxy(pid)  # type: ignore[return-value]

    def update_proxy(
        self,
        proxy_id: str,
        *,
        name: str | None = None,
        url: str | None = None,
        is_default: bool | None = None,
    ) -> dict[str, Any] | None:
        existing = self.get_proxy(proxy_id)
        if not existing:
            return None
        with self.tx() as con:
            if is_default is True:
                con.execute("UPDATE proxies SET is_default=0")
                con.execute("UPDATE proxies SET is_default=1 WHERE id=?", (proxy_id,))
            if not existing["builtin"]:
                if name is not None:
                    con.execute("UPDATE proxies SET name=? WHERE id=?", (name.strip(), proxy_id))
                if url is not None:
                    u = url.strip()
                    proto = "socks5" if u.lower().startswith("socks5") else "https" if u.lower().startswith("https") else "http"
                    enc = self.vault.encrypt_str(u) if u else ""
                    con.execute("UPDATE proxies SET url_enc=?, protocol=? WHERE id=?", (enc, proto, proxy_id))
        return self.get_proxy(proxy_id)

    def update_proxy_probe(
        self, proxy_id: str, *, latency_ms: int | None, exit_ip: str, location: str, status: str
    ) -> dict[str, Any] | None:
        with self.tx() as con:
            con.execute(
                """UPDATE proxies SET last_latency_ms=?, last_exit_ip=?, last_location=?, last_checked_at=?, status=?
                   WHERE id=?""",
                (latency_ms, exit_ip, location, now_str(), status, proxy_id),
            )
        return self.get_proxy(proxy_id)

    def delete_proxy(self, proxy_id: str) -> bool:
        if proxy_id == "direct":
            return False
        with self.tx() as con:
            cur = con.execute("DELETE FROM proxies WHERE id=? AND builtin=0", (proxy_id,))
            if cur.rowcount <= 0:
                return False
            # 若删除的是默认代理，将直连设为默认，并把绑定的任务回退到 direct
            has_def = con.execute("SELECT 1 FROM proxies WHERE is_default=1").fetchone()
            fallback = "direct"
            if not has_def:
                con.execute("UPDATE proxies SET is_default=1 WHERE id='direct'")
            else:
                row = con.execute("SELECT id FROM proxies WHERE is_default=1").fetchone()
                if row:
                    fallback = row["id"]
            con.execute("UPDATE jobs SET proxy_id=? WHERE proxy_id=?", (fallback, proxy_id))
            return True

    # ---------- Jobs ----------
    def _row_to_job(self, r: sqlite3.Row, con: sqlite3.Connection) -> dict[str, Any]:
        secrets_dict = self.vault.decrypt_json(r["secrets_enc"]) if r["secrets_enc"] else {}
        config_dict = json.loads(r["config_json"] or "{}")
        streak = self._compute_streak_7d(r["id"], bool(r["enabled"]), r["status"], con)
        latest_shot = None
        if r["latest_run_id"]:
            srow = con.execute("SELECT screenshot_path FROM runs WHERE id=?", (r["latest_run_id"],)).fetchone()
            if srow and srow["screenshot_path"]:
                latest_shot = f"/api/runs/{r['latest_run_id']}/screenshot"
        return {
            "id": r["id"],
            "name": r["name"],
            "plugin_id": r["plugin_id"],
            "enabled": bool(r["enabled"]),
            "status": r["status"],
            "cron": r["cron"],
            "random_delay_sec": int(r["random_delay_sec"]),
            "max_retries": int(r["max_retries"]),
            "consecutive_failures": int(r["consecutive_failures"]),
            "proxy_id": r["proxy_id"],
            "notify_policy": r["notify_policy"],
            "slot_tag": r["slot_tag"],
            "cooldown_reason": r["cooldown_reason"],
            "config": config_dict,
            "secret_keys": sorted(secrets_dict.keys()),
            "last_run_at": r["last_run_at"],
            "last_duration_sec": float(r["last_duration_sec"]),
            "summary": r["summary"],
            "latest_run_id": r["latest_run_id"],
            "latest_screenshot_url": latest_shot,
            "streak_7d": streak,
            "created_at": r["created_at"],
            "updated_at": r["updated_at"],
        }

    def _compute_streak_7d(
        self, job_id: str, enabled: bool, current_status: str, con: sqlite3.Connection
    ) -> list[dict[str, str]]:
        today = datetime.now(tz=CST).date()
        days = [(today - timedelta(days=i)).isoformat() for i in range(6, -1, -1)]
        rows = con.execute(
            """SELECT run_date, status FROM runs
               WHERE job_id=? AND run_date >= ?
               ORDER BY started_at ASC""",
            (job_id, days[0]),
        ).fetchall()
        by_day: dict[str, str] = {}
        for row in rows:
            by_day[row["run_date"]] = row["status"]
        out: list[dict[str, str]] = []
        for idx, d in enumerate(days):
            st = by_day.get(d)
            if st is None:
                if idx == 6 and not enabled:
                    st = "disabled"
                elif idx == 6 and current_status == "running":
                    st = "running"
                else:
                    st = "none"
            out.append({"date": d, "status": st})
        return out

    def list_jobs(self) -> list[dict[str, Any]]:
        with self.tx() as con:
            rows = con.execute("SELECT * FROM jobs ORDER BY created_at ASC").fetchall()
            return [self._row_to_job(r, con) for r in rows]

    def get_job(self, job_id: str) -> dict[str, Any] | None:
        with self.tx() as con:
            r = con.execute("SELECT * FROM jobs WHERE id=?", (job_id,)).fetchone()
            return self._row_to_job(r, con) if r else None

    def get_job_secrets(self, job_id: str) -> dict[str, str]:
        with self.tx() as con:
            r = con.execute("SELECT secrets_enc FROM jobs WHERE id=?", (job_id,)).fetchone()
            if not r or not r["secrets_enc"]:
                return {}
            raw = self.vault.decrypt_json(r["secrets_enc"])
            return {str(k): str(v) for k, v in raw.items() if v is not None}

    def create_job(
        self,
        *,
        name: str,
        plugin_id: str,
        cron: str,
        random_delay_sec: int = 300,
        max_retries: int = 5,
        proxy_id: str = "direct",
        notify_policy: str = "on_fail",
        enabled: bool = True,
        config: dict[str, Any] | None = None,
        secrets_map: dict[str, str] | None = None,
        job_id: str | None = None,
    ) -> dict[str, Any]:
        jid = job_id or f"job-{secrets.token_hex(4)}"
        ts = now_str()
        clean_secrets = {k: str(v) for k, v in (secrets_map or {}).items() if v is not None and str(v) != ""}
        sec_enc = self.vault.encrypt_json(clean_secrets) if clean_secrets else ""
        with self.tx() as con:
            con.execute(
                """INSERT INTO jobs (id, name, plugin_id, enabled, status, cron, random_delay_sec, max_retries,
                   proxy_id, notify_policy, config_json, secrets_enc, summary, created_at, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    jid,
                    name.strip(),
                    plugin_id.strip(),
                    1 if enabled else 0,
                    "ok" if enabled else "disabled",
                    cron.strip(),
                    max(0, int(random_delay_sec)),
                    _clamp_retries(max_retries),
                    proxy_id or "direct",
                    notify_policy if notify_policy in ("on_fail", "on_success", "always", "silent") else "on_fail",
                    json.dumps(config or {}, ensure_ascii=False),
                    sec_enc,
                    "尚未执行",
                    ts,
                    ts,
                ),
            )
        return self.get_job(jid)  # type: ignore[return-value]

    def update_job(self, job_id: str, patch: dict[str, Any]) -> dict[str, Any] | None:
        existing = self.get_job(job_id)
        if not existing:
            return None
        columns = ("name", "cron", "proxy_id", "notify_policy", "slot_tag", "cooldown_reason", "status", "summary")
        changes = {col: patch[col] for col in columns if col in patch}
        enabled = patch["enabled"] if patch.get("enabled") is not None else existing["enabled"]
        if enabled != existing["enabled"]:
            changes["enabled"] = int(enabled)
            changes.setdefault("status", "idle" if enabled else "disabled")
        reset = patch.get("reset_failures") or (enabled and not existing["enabled"])
        if patch.get("max_retries") is not None:
            limit = _clamp_retries(patch["max_retries"])
            changes["max_retries"] = limit
            if (
                limit > existing["max_retries"]
                and limit > existing["consecutive_failures"]
                and (existing["cooldown_reason"] or "").startswith(RETRY_LIMIT_PREFIX)
            ):
                reset = True
        if "random_delay_sec" in patch:
            changes["random_delay_sec"] = max(0, int(patch["random_delay_sec"]))
        if "config" in patch and isinstance(patch["config"], dict):
            changes["config_json"] = json.dumps(patch["config"], ensure_ascii=False)
        if patch.get("secrets"):
            merged = self.get_job_secrets(job_id)
            secrets_updated = False
            for k, v in patch["secrets"].items():
                if v is None and k in merged:
                    del merged[k]
                    secrets_updated = True
                elif v is not None and str(v) != "":
                    merged[str(k)] = str(v)
                    secrets_updated = True
            if secrets_updated:
                changes["secrets_enc"] = self.vault.encrypt_json(merged) if merged else ""
                reset = True
        if reset:
            changes.update(consecutive_failures=0, cooldown_reason=None)
            if existing["cooldown_reason"] or existing["status"] in ("need_action", "failed", "timeout"):
                changes.setdefault("status", "idle" if enabled else "disabled")

        if changes:
            changes["updated_at"] = now_str()
            fields = ", ".join(f"{col}=?" for col in changes)
            with self.tx() as con:
                con.execute(f"UPDATE jobs SET {fields} WHERE id=?", (*changes.values(), job_id))
        return self.get_job(job_id)

    def delete_job(self, job_id: str) -> bool:
        with self.tx() as con:
            cur = con.execute("DELETE FROM jobs WHERE id=?", (job_id,))
            return cur.rowcount > 0

    # ---------- Runs ----------
    def create_run(self, *, job_id: str, trigger: str = "manual") -> str:
        rid = f"run-{secrets.token_hex(6)}"
        ts = now_str()
        with self.tx() as con:
            con.execute(
                """INSERT INTO runs (id, job_id, trigger, status, run_date, started_at, logs_json)
                   VALUES (?, ?, ?, 'running', ?, ?, '[]')""",
                (rid, job_id, trigger, today_str(), ts),
            )
            con.execute(
                "UPDATE jobs SET status='running', latest_run_id=?, updated_at=? WHERE id=?",
                (rid, ts, job_id),
            )
        return rid

    def finish_run(
        self,
        *,
        run_id: str,
        job_id: str,
        status: str,
        duration_sec: float,
        summary: str,
        logs: list[str],
        screenshot_path: str = "",
        cooldown_reason: str | None = None,
        slot_tag: str | None = None,
        notified: bool = False,
    ) -> str | None:
        """记录结果并返回最终冷却原因，按执行结束时的任务配置判断上限。"""
        ts = now_str()
        with self.tx() as con:
            con.execute(
                """UPDATE runs SET status=?, finished_at=?, duration_sec=?, summary=?, logs_json=?,
                   screenshot_path=?, notified=? WHERE id=?""",
                (
                    status,
                    ts,
                    round(duration_sec, 2),
                    summary,
                    json.dumps(logs, ensure_ascii=False),
                    screenshot_path,
                    1 if notified else 0,
                    run_id,
                ),
            )
            job = con.execute(
                "SELECT consecutive_failures, max_retries FROM jobs WHERE id=?", (job_id,)
            ).fetchone()
            if not job:
                return None
            failures = job["consecutive_failures"]
            if status in ("ok", "partial"):
                failures = 0
                cooldown_reason = None
            elif status in ("failed", "timeout"):
                failures += 1
                limit = job["max_retries"]
                if failures >= limit:
                    cooldown_reason = f"{RETRY_LIMIT_PREFIX}（{failures}/{limit} 次），已暂停调度：{summary}"
            job_fields = [
                "status=?",
                "last_run_at=?",
                "last_duration_sec=?",
                "summary=?",
                "latest_run_id=?",
                "consecutive_failures=?",
                "cooldown_reason=?",
                "updated_at=?",
            ]
            job_vals: list[Any] = [
                status,
                ts,
                round(duration_sec, 2),
                summary,
                run_id,
                failures,
                cooldown_reason,
                ts,
            ]
            if slot_tag:
                job_fields.append("slot_tag=?")
                job_vals.append(slot_tag)
            job_vals.append(job_id)
            con.execute(f"UPDATE jobs SET {', '.join(job_fields)} WHERE id=?", job_vals)
            return cooldown_reason

    def update_run_post_actions(
        self,
        run_id: str,
        *,
        logs: list[str] | None = None,
        notified: bool | None = None,
    ) -> None:
        fields: list[str] = []
        vals: list[Any] = []
        if logs is not None:
            fields.append("logs_json=?")
            vals.append(json.dumps(logs, ensure_ascii=False))
        if notified is not None:
            fields.append("notified=?")
            vals.append(1 if notified else 0)
        if not fields:
            return
        vals.append(run_id)
        with self.tx() as con:
            con.execute(f"UPDATE runs SET {', '.join(fields)} WHERE id=?", vals)

    def list_runs(self, job_id: str, *, limit: int = 20) -> list[dict[str, Any]]:
        with self.tx() as con:
            rows = con.execute(
                "SELECT * FROM runs WHERE job_id=? ORDER BY started_at DESC, rowid DESC LIMIT ?",
                (job_id, limit),
            ).fetchall()
        return [self._row_to_run(r) for r in rows]

    def get_run(self, run_id: str) -> dict[str, Any] | None:
        with self.tx() as con:
            r = con.execute("SELECT * FROM runs WHERE id=?", (run_id,)).fetchone()
            return self._row_to_run(r) if r else None

    def _row_to_run(self, r: sqlite3.Row) -> dict[str, Any]:
        return {
            "id": r["id"],
            "job_id": r["job_id"],
            "trigger": r["trigger"],
            "status": r["status"],
            "run_date": r["run_date"],
            "started_at": r["started_at"],
            "finished_at": r["finished_at"],
            "duration_sec": float(r["duration_sec"]),
            "summary": r["summary"],
            "logs": json.loads(r["logs_json"] or "[]"),
            "screenshot_path": r["screenshot_path"],
            "screenshot_url": f"/api/runs/{r['id']}/screenshot" if r["screenshot_path"] else None,
            "notified": bool(r["notified"]),
        }

    # ---------- Notifications ----------
    def get_notifications_raw(self) -> dict[str, Any]:
        data = self.kv_get("notifications") or {}
        tg = data.get("telegram") or {}
        wh = data.get("webhook") or {}
        dg = data.get("daily_digest") or {}
        token = self.vault.decrypt_str(tg.get("bot_token_enc", "")) if tg.get("bot_token_enc") else ""
        return {
            "telegram": {
                "enabled": bool(tg.get("enabled", False)),
                "bot_token": token,
                "chat_id": str(tg.get("chat_id") or ""),
                "attach_screenshot": bool(tg.get("attach_screenshot", True)),
            },
            "webhook": {
                "enabled": bool(wh.get("enabled", False)),
                "url": str(wh.get("url") or ""),
                "method": str(wh.get("method") or "POST").upper(),
            },
            "daily_digest": {
                "enabled": bool(dg.get("enabled", True)),
                "time": str(dg.get("time") or "11:05"),
                "only_when_issues": bool(dg.get("only_when_issues", False)),
            },
        }

    def get_notifications_public(self) -> dict[str, Any]:
        raw = self.get_notifications_raw()
        tok = raw["telegram"]["bot_token"]
        masked = f"{tok[:6]}****{tok[-4:]}" if len(tok) > 12 else ("已配置" if tok else "")
        return {
            "telegram": {
                "enabled": raw["telegram"]["enabled"],
                "bot_masked": masked,
                "has_token": bool(tok),
                "chat_id": raw["telegram"]["chat_id"],
                "attach_screenshot": raw["telegram"]["attach_screenshot"],
            },
            "webhook": raw["webhook"],
            "daily_digest": raw["daily_digest"],
        }

    def save_notifications(self, payload: dict[str, Any]) -> dict[str, Any]:
        cur = self.get_notifications_raw()
        tg_in = payload.get("telegram") or {}
        wh_in = payload.get("webhook") or {}
        dg_in = payload.get("daily_digest") or {}

        new_token = str(tg_in.get("bot_token") or "").strip() or cur["telegram"]["bot_token"]
        stored = {
            "telegram": {
                "enabled": bool(tg_in.get("enabled", cur["telegram"]["enabled"])),
                "bot_token_enc": self.vault.encrypt_str(new_token) if new_token else "",
                "chat_id": str(tg_in.get("chat_id", cur["telegram"]["chat_id"])).strip(),
                "attach_screenshot": bool(tg_in.get("attach_screenshot", cur["telegram"]["attach_screenshot"])),
            },
            "webhook": {
                "enabled": bool(wh_in.get("enabled", cur["webhook"]["enabled"])),
                "url": str(wh_in.get("url", cur["webhook"]["url"])).strip(),
                "method": str(wh_in.get("method", cur["webhook"]["method"])).upper(),
            },
            "daily_digest": {
                "enabled": bool(dg_in.get("enabled", cur["daily_digest"]["enabled"])),
                "time": str(dg_in.get("time", cur["daily_digest"]["time"])).strip() or "11:05",
                "only_when_issues": bool(dg_in.get("only_when_issues", cur["daily_digest"]["only_when_issues"])),
            },
        }
        self.kv_set("notifications", stored)
        return self.get_notifications_public()
