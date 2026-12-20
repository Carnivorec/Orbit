"""Orbit 插件运行时上下文（TaskContext）：聚合 HTTP、浏览器、验证器、会话与实时日志。"""

from __future__ import annotations

import json
import os
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import httpx

from .browser import BrowserManager
from .solvers import DEFAULT_UA, Solvers

CST = timezone(timedelta(hours=8))


def _sanitize_line(text: str, secret_values: list[str]) -> str:
    out = text
    for sec in secret_values:
        if sec and len(sec) >= 4:
            out = out.replace(sec, "***")
    return out


class TaskLogger:
    """将日志以结构化 JSONL 推给父进程主控，实时透传至 SSE 并落盘。"""

    def __init__(self, secret_values: list[str] | None = None) -> None:
        self._secrets = [s for s in (secret_values or []) if s]

    def _emit(self, level: str, message: str) -> None:
        ts = datetime.now(tz=CST).strftime("%H:%M:%S")
        clean = _sanitize_line(str(message), self._secrets)
        line = f"{ts} [{level}] {clean}"
        payload = {"type": "log", "level": level, "line": line}
        sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
        sys.stdout.flush()

    def info(self, message: str) -> None:
        self._emit("INFO", message)

    def warn(self, message: str) -> None:
        self._emit("WARN", message)

    warning = warn

    def error(self, message: str) -> None:
        self._emit("ERROR", message)


class SessionStore:
    """管理单任务实例的持久化 Cookie / storage_state / 业务键值状态。"""

    def __init__(self, session_dir: Path) -> None:
        self.session_dir = session_dir
        self.session_dir.mkdir(parents=True, exist_ok=True)
        self.state_path = self.session_dir / "storage_state.json"
        self.kv_path = self.session_dir / "session_kv.json"

    def load_cookies_dict(self, domain_filter: str | None = None) -> dict[str, str]:
        if not self.state_path.exists():
            return {}
        try:
            payload = json.loads(self.state_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return {}
        now = time.time()
        out: dict[str, str] = {}
        for item in payload.get("cookies", []):
            name = item.get("name")
            value = item.get("value")
            domain = str(item.get("domain") or "")
            expires = item.get("expires")
            if not name or value is None:
                continue
            if isinstance(expires, (int, float)) and expires > 0 and expires < now:
                continue
            if domain_filter and domain_filter not in domain:
                continue
            out[str(name)] = str(value)
        return out

    def load_httpx_cookies(self) -> httpx.Cookies:
        jar = httpx.Cookies()
        if not self.state_path.exists():
            return jar
        try:
            payload = json.loads(self.state_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return jar
        now = time.time()
        for item in payload.get("cookies", []):
            name = item.get("name")
            value = item.get("value")
            domain = str(item.get("domain") or "")
            path = str(item.get("path") or "/")
            expires = item.get("expires")
            if not name or value is None:
                continue
            if isinstance(expires, (int, float)) and expires > 0 and expires < now:
                continue
            jar.set(str(name), str(value), domain=domain, path=path)
        return jar

    def save_cookies_dict(self, cookies: dict[str, str], *, domain: str) -> None:
        items = [
            {
                "name": str(k),
                "value": str(v),
                "domain": domain,
                "path": "/",
                "expires": -1,
                "httpOnly": False,
                "secure": True,
                "sameSite": "Lax",
            }
            for k, v in cookies.items()
            if k and v is not None
        ]
        self._write_state({"cookies": items, "origins": []})

    def save_from_browser(self, handle: Any) -> None:
        handle.save_state()

    def _write_state(self, payload: dict[str, Any]) -> None:
        self.session_dir.mkdir(parents=True, exist_ok=True)
        tmp = self.state_path.with_suffix(".tmp")
        tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        if os.name == "posix":
            os.chmod(tmp, 0o600)
        os.replace(tmp, self.state_path)
        if os.name == "posix":
            os.chmod(self.state_path, 0o600)

    def get_kv(self, key: str, default: Any = None) -> Any:
        if not self.kv_path.exists():
            return default
        try:
            data = json.loads(self.kv_path.read_text(encoding="utf-8"))
            return data.get(key, default)
        except (OSError, json.JSONDecodeError):
            return default

    def set_kv(self, key: str, value: Any) -> None:
        data: dict[str, Any] = {}
        if self.kv_path.exists():
            try:
                data = json.loads(self.kv_path.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError):
                data = {}
        data[key] = value
        self.kv_path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        if os.name == "posix":
            os.chmod(self.kv_path, 0o600)


class TaskContext:
    """传递给插件 `run(ctx)` 的完整工具箱。"""

    def __init__(
        self,
        *,
        job_id: str,
        job_name: str,
        plugin_id: str,
        run_id: str,
        config: dict[str, Any],
        secrets: dict[str, str],
        proxy_url: str | None,
        proxy_name: str,
        session_dir: Path,
        screenshots_dir: Path,
        default_engine: str = "camoufox",
        user_agent: str = DEFAULT_UA,
    ) -> None:
        self.job_id = job_id
        self.job_name = job_name
        self.plugin_id = plugin_id
        self.run_id = run_id
        self.config = dict(config)
        self.secrets = dict(secrets)
        self.proxy_url = proxy_url or None
        self.proxy_name = proxy_name
        self.default_engine = default_engine
        self.user_agent = user_agent
        self.screenshots_dir = screenshots_dir
        self.screenshots_dir.mkdir(parents=True, exist_ok=True)
        self.session = SessionStore(session_dir)
        self.log = TaskLogger(list(self.secrets.values()))
        self.solvers = Solvers(self.log)
        self._http: httpx.Client | None = None

    @property
    def http(self) -> httpx.Client:
        if self._http is None:
            self._http = httpx.Client(
                cookies=self.session.load_httpx_cookies(),
                proxy=self.proxy_url,
                timeout=httpx.Timeout(25.0, connect=12.0),
                follow_redirects=True,
                headers={
                    "User-Agent": self.user_agent,
                    "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
                },
            )
        return self._http

    def curl_session(self, impersonate: str = "chrome124") -> Any:
        """返回带代理与浏览器 TLS 指纹伪装的 curl_cffi Session。"""
        from curl_cffi.requests import Session as CurlSession

        proxies = {"http": self.proxy_url, "https": self.proxy_url} if self.proxy_url else None
        return CurlSession(impersonate=impersonate, proxies=proxies, timeout=25)

    def browser(self, *, engine: str | None = None, headless: bool = True) -> BrowserManager:
        return BrowserManager(
            engine=engine or self.default_engine,
            proxy_url=self.proxy_url,
            state_path=self.session.state_path,
            headless=headless,
            user_agent=self.user_agent,
            logger=self.log,
        )

    def save_screenshot(self, page: Any, tag: str = "capture") -> str:
        safe_tag = "".join(c if c.isalnum() or c in "-_" else "_" for c in tag)[:40]
        dest = self.screenshots_dir / f"{self.run_id}_{safe_tag}.png"
        page.screenshot(path=str(dest), full_page=False)
        self.log.info(f"已保存现场截图: {dest.name}")
        return str(dest)

    def close(self) -> None:
        if self._http is not None:
            try:
                self._http.close()
            except Exception:
                pass
            self._http = None
