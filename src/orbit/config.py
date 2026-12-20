"""Orbit 引导配置加载（config.yaml + 环境变量）。"""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import yaml


@dataclass
class OrbitConfig:
    listen_host: str = "127.0.0.1"
    listen_port: int = 18780
    console_origin: str = "https://orbit.carnivoretech.com"
    timezone: str = "Asia/Shanghai"
    data_dir: Path = field(default_factory=lambda: Path("data"))
    tasks_dir: Path = field(default_factory=lambda: Path("tasks"))
    logs_dir: Path = field(default_factory=lambda: Path("logs"))
    web_dir: Path = field(default_factory=lambda: Path("web/dist"))
    browser_max_concurrency: int = 1
    task_timeout_sec: int = 240
    trusted_proxies: list[str] = field(default_factory=lambda: ["127.0.0.1", "::1"])
    screenshot_retention_days: int = 14
    secure_cookie: bool = True

    @property
    def domain(self) -> str:
        return urlsplit(self.console_origin).hostname or "localhost"

    @property
    def db_path(self) -> Path:
        return self.data_dir / "orbit.db"

    @property
    def secret_key_path(self) -> Path:
        return self.data_dir / "secret.key"

    @property
    def sessions_dir(self) -> Path:
        return self.data_dir / "sessions"

    @property
    def screenshots_dir(self) -> Path:
        return self.data_dir / "screenshots"

    @property
    def uv_cache_dir(self) -> Path:
        return self.data_dir / "uv-cache"

    def ensure_dirs(self) -> None:
        for d in (
            self.data_dir,
            self.sessions_dir,
            self.screenshots_dir,
            self.uv_cache_dir,
            self.tasks_dir,
            self.logs_dir,
        ):
            d.mkdir(parents=True, exist_ok=True)


def _resolve_path(base: Path, raw: str | None, default_rel: str) -> Path:
    val = (raw or default_rel).strip()
    p = Path(val)
    return p if p.is_absolute() else (base / p).resolve()


def load_config(config_path: str | Path | None = None) -> OrbitConfig:
    raw_path = config_path or os.environ.get("ORBIT_CONFIG")
    cfg_file = Path(raw_path).resolve() if raw_path else None
    data: dict[str, Any] = {}
    base_dir = Path.cwd().resolve()

    if cfg_file and cfg_file.exists():
        base_dir = cfg_file.parent
        loaded = yaml.safe_load(cfg_file.read_text(encoding="utf-8"))
        if isinstance(loaded, dict):
            data = loaded

    server = data.get("server") if isinstance(data.get("server"), dict) else {}
    paths = data.get("paths") if isinstance(data.get("paths"), dict) else {}
    runtime = data.get("runtime") if isinstance(data.get("runtime"), dict) else {}

    origin = str(
        os.environ.get("ORBIT_ORIGIN")
        or server.get("console_origin")
        or "https://orbit.carnivoretech.com"
    ).rstrip("/")

    secure_cookie_raw = os.environ.get("ORBIT_SECURE_COOKIE")
    if secure_cookie_raw is not None:
        secure_cookie = secure_cookie_raw.strip().lower() in ("1", "true", "yes")
    else:
        secure_cookie = bool(server.get("secure_cookie", origin.startswith("https://")))

    cfg = OrbitConfig(
        listen_host=str(os.environ.get("ORBIT_HOST") or server.get("host") or "127.0.0.1"),
        listen_port=int(os.environ.get("ORBIT_PORT") or server.get("port") or 18780),
        console_origin=origin,
        timezone=str(os.environ.get("TZ") or runtime.get("timezone") or "Asia/Shanghai"),
        data_dir=_resolve_path(base_dir, os.environ.get("ORBIT_DATA_DIR") or paths.get("data_dir"), "data"),
        tasks_dir=_resolve_path(base_dir, os.environ.get("ORBIT_TASKS_DIR") or paths.get("tasks_dir"), "tasks"),
        logs_dir=_resolve_path(base_dir, os.environ.get("ORBIT_LOGS_DIR") or paths.get("logs_dir"), "logs"),
        web_dir=_resolve_path(base_dir, os.environ.get("ORBIT_WEB_DIR") or paths.get("web_dir"), "web/dist"),
        browser_max_concurrency=max(1, int(runtime.get("browser_max_concurrency", 1))),
        task_timeout_sec=max(30, int(runtime.get("task_timeout_sec", 240))),
        trusted_proxies=list(server.get("trusted_proxies") or ["127.0.0.1", "::1"]),
        screenshot_retention_days=max(1, int(runtime.get("screenshot_retention_days", 14))),
        secure_cookie=secure_cookie,
    )
    cfg.ensure_dirs()
    return cfg
