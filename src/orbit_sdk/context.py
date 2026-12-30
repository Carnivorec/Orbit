"""Orbit 插件运行时上下文（TaskContext）：聚合 HTTP、浏览器、验证器、会话与实时日志。"""

from __future__ import annotations

import json
import os
import re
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


def _normalize_curl_proxy(proxy_url: str | None) -> str | None:
    """将 socks5:// / socks4:// 归一化为远端 DNS 解析的 socks5h:// / socks4a://，避免 libcurl 本地解析 IPv6 AAAA 报 (97)。"""
    if not proxy_url:
        return None
    raw = proxy_url.strip()
    low = raw.lower()
    if low.startswith("socks5://"):
        return "socks5h://" + raw[len("socks5://") :]
    if low.startswith("socks4://"):
        return "socks4a://" + raw[len("socks4://") :]
    return raw


def _ua_family(ua: str) -> str:
    low = (ua or "").lower()
    if "firefox/" in low:
        return "firefox"
    if "chrome/" in low or "chromium/" in low:
        return "chrome"
    return ""


def _extract_ua_major(ua: str, family: str) -> int | None:
    pattern = r"Firefox/(\d+)" if family == "firefox" else r"Chrom(?:e|ium)/(\d+)"
    m = re.search(pattern, ua or "", flags=re.I)
    return int(m.group(1)) if m else None


def resolve_curl_impersonate(
    *,
    requested: str | None = None,
    engine: str = "camoufox",
    user_agent: str = "",
    available_targets: list[str] | None = None,
) -> tuple[str, str | None]:
    """根据已保存会话或默认浏览器引擎选择匹配的 curl_cffi TLS 指纹与 User-Agent。"""
    saved_ua = (user_agent or "").strip()
    saved_family = _ua_family(saved_ua)

    if requested:
        req = requested.strip()
        req_low = req.lower()
        req_family = "firefox" if req_low.startswith("firefox") else ("chrome" if req_low.startswith("chrome") else "")
        matched_ua: str | None = None
        if saved_ua and req_family and saved_family == req_family:
            if req_family == "firefox":
                matched_ua = saved_ua
            else:
                req_ver = int(req_low[6:]) if req_low[6:].isdigit() else None
                if req_ver is not None and _extract_ua_major(saved_ua, "chrome") == req_ver:
                    matched_ua = saved_ua
        return req, matched_ua

    target_family = "firefox" if (saved_family == "firefox" or (not saved_family and (engine or "").lower() == "camoufox")) else "chrome"

    if available_targets is None:
        try:
            from curl_cffi.requests import BrowserType

            available_targets = [x.value for x in BrowserType]
        except Exception:
            available_targets = []

    versioned: list[tuple[int, str]] = []
    prefix_len = len(target_family)
    for name in available_targets:
        low = name.lower()
        if low.startswith(target_family) and low[prefix_len:].isdigit():
            versioned.append((int(low[prefix_len:]), name))
    versioned.sort(key=lambda item: item[0])

    fallback = "firefox135" if target_family == "firefox" else "chrome124"
    major = _extract_ua_major(saved_ua, target_family) if saved_family == target_family else None
    chosen_ver: int | None = None
    if not versioned:
        chosen = fallback
    else:
        if major is not None:
            le = [(ver, name) for ver, name in versioned if ver <= major]
            chosen_ver, chosen = le[-1] if le else versioned[0]
        else:
            chosen_ver, chosen = versioned[-1]

    # Firefox 无 sec-ch-ua 头，可直接原样透传浏览器 UA；Chrome 仅在主版本一致时覆写 UA，避免与 sec-ch-ua 分裂
    matched_ua = None
    if saved_ua and saved_family == target_family:
        if target_family == "firefox" or (chosen_ver is not None and major == chosen_ver):
            matched_ua = saved_ua
    return chosen, matched_ua


class SessionStore:
    """管理单任务实例的持久化 Cookie / storage_state / 浏览器指纹画像 / 业务键值状态。"""

    def __init__(self, session_dir: Path) -> None:
        self.session_dir = session_dir
        self.session_dir.mkdir(parents=True, exist_ok=True)
        self.state_path = self.session_dir / "storage_state.json"
        self.profile_path = self.session_dir / "browser_profile.json"
        self.kv_path = self.session_dir / "session_kv.json"

    def load_browser_profile(self) -> dict[str, Any]:
        if not self.profile_path.exists():
            return {}
        try:
            data = json.loads(self.profile_path.read_text(encoding="utf-8"))
            return data if isinstance(data, dict) else {}
        except (OSError, json.JSONDecodeError):
            return {}

    def save_browser_profile(self, *, engine: str, user_agent: str = "") -> None:
        self.session_dir.mkdir(parents=True, exist_ok=True)
        tmp = self.profile_path.with_suffix(".tmp")
        payload = {"engine": engine, "user_agent": user_agent, "updated_at": time.time()}
        tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        if os.name == "posix":
            os.chmod(tmp, 0o600)
        os.replace(tmp, self.profile_path)
        if os.name == "posix":
            os.chmod(self.profile_path, 0o600)

    def clear_browser_profile(self) -> None:
        try:
            if self.profile_path.exists():
                self.profile_path.unlink()
        except OSError:
            pass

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
            prof = self.session.load_browser_profile()
            eff_ua = str(prof.get("user_agent") or "").strip() or self.user_agent
            self._http = httpx.Client(
                cookies=self.session.load_httpx_cookies(),
                proxy=self.proxy_url,
                timeout=httpx.Timeout(25.0, connect=12.0),
                follow_redirects=True,
                headers={
                    "User-Agent": eff_ua,
                    "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
                },
            )
        return self._http

    def curl_session(self, impersonate: str | None = None) -> Any:
        """返回带代理且与持久化会话浏览器家族（Camoufox=Firefox / Chromium=Chrome）自动对齐的 curl_cffi Session。"""
        from curl_cffi.requests import Session as CurlSession

        prof = self.session.load_browser_profile()
        eff_engine = str(prof.get("engine") or self.default_engine or "http").lower()
        eff_ua = str(prof.get("user_agent") or "").strip()
        chosen_imp, matched_ua = resolve_curl_impersonate(
            requested=impersonate,
            engine=eff_engine,
            user_agent=eff_ua,
        )
        norm_proxy = _normalize_curl_proxy(self.proxy_url)
        proxies = {"http": norm_proxy, "https": norm_proxy} if norm_proxy else None
        sess = CurlSession(impersonate=chosen_imp, proxies=proxies, timeout=25)
        if matched_ua:
            sess.headers["User-Agent"] = matched_ua
        return sess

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
