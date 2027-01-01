"""双引擎浏览器管理器（Camoufox 主攻 CF + 系统 Chromium 主攻阿里云滑块/Chrome 站）。"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import time
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

from .solvers import DEFAULT_UA

STEALTH_INIT_SCRIPT = """
Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
window.chrome = window.chrome || { runtime: {} };
Object.defineProperty(navigator, 'languages', { get: () => ['zh-CN', 'zh', 'en-US', 'en'] });
"""


_TRANSIENT_CF_COOKIES = frozenset({"__cf_ob"})


def _cookie_expires(item: dict[str, Any]) -> float:
    raw = item.get("expires")
    if isinstance(raw, (int, float)) and not isinstance(raw, bool):
        return float(raw)
    return -1.0


def _domain_covers(parent_domain: str, child_domain: str) -> bool:
    """判断泛域名 parent_domain（以 '.' 开头）是否覆盖具体域名 child_domain。"""
    p = parent_domain.strip().lower()
    c = child_domain.strip().lower()
    if not p.startswith(".") or not c or c == p:
        return False
    root = p[1:]
    c_clean = c.lstrip(".")
    return c_clean == root or c_clean.endswith(p)


def sanitize_storage_state(payload: dict[str, Any], *, now: float | None = None) -> dict[str, Any]:
    """清洗 Playwright storage_state：去除瞬态 __cf_ob、合并重复 cf_clearance 及泛域导入残留冲突。"""
    if not isinstance(payload, dict):
        return {"cookies": [], "origins": []}
    raw_cookies = payload.get("cookies")
    if not isinstance(raw_cookies, list):
        return {**payload, "cookies": []}

    cur_ts = time.time() if now is None else float(now)

    # 1) 过滤非法/已过期/瞬态 __cf_ob，并按 (name, domain, path) 精确去重（优先有 expires 且更新，其次靠后条目）
    exact_map: dict[tuple[str, str, str], tuple[int, dict[str, Any]]] = {}
    for idx, item in enumerate(raw_cookies):
        if not isinstance(item, dict):
            continue
        name = str(item.get("name") or "").strip()
        domain = str(item.get("domain") or "").strip()
        path = str(item.get("path") or "/")
        if not name or not domain or name in _TRANSIENT_CF_COOKIES:
            continue
        exp = _cookie_expires(item)
        if exp > 0 and exp < cur_ts:
            continue
        key = (name, domain.lower(), path)
        prev = exact_map.get(key)
        if prev is None:
            exact_map[key] = (idx, item)
            continue
        prev_idx, prev_item = prev
        prev_exp = _cookie_expires(prev_item)
        # 有真实过期时间优于会话态(-1)；同为持久化时取更晚过期的；相同则取后写入的
        prev_rank = (1 if prev_exp > 0 else 0, prev_exp, prev_idx)
        cur_rank = (1 if exp > 0 else 0, exp, idx)
        if cur_rank >= prev_rank:
            exact_map[key] = (idx, item)

    deduped = [item for _, item in sorted(exact_map.values(), key=lambda pair: pair[0])]

    # 2) 消解父泛域与具体子域的同名同路径冲突：
    #    a) 手动急救导入的泛域会话 Cookie (expires <= 0, 非 httpOnly) 遇到同站子域真实服务端 Cookie (expires > 0 或 httpOnly) 时丢弃旧泛域项
    #    b) cf_clearance 在同一父子域树内仅保留最新一条
    drop_indices: set[int] = set()
    for i, item in enumerate(deduped):
        name = str(item.get("name") or "").strip()
        dom = str(item.get("domain") or "").strip().lower()
        path = str(item.get("path") or "/")
        exp = _cookie_expires(item)

        if name == "cf_clearance":
            for j, other in enumerate(deduped):
                if i == j or str(other.get("name") or "").strip() != "cf_clearance" or str(other.get("path") or "/") != path:
                    continue
                odom = str(other.get("domain") or "").strip().lower()
                if _domain_covers(dom, odom) or _domain_covers(odom, dom):
                    oexp = _cookie_expires(other)
                    if (1 if oexp > 0 else 0, oexp, j) > (1 if exp > 0 else 0, exp, i):
                        drop_indices.add(i)
                        break
            continue

        if dom.startswith(".") and exp <= 0 and not bool(item.get("httpOnly")):
            for j, other in enumerate(deduped):
                if i == j or str(other.get("name") or "").strip() != name or str(other.get("path") or "/") != path:
                    continue
                odom = str(other.get("domain") or "").strip().lower()
                if _domain_covers(dom, odom) and (_cookie_expires(other) > 0 or bool(other.get("httpOnly"))):
                    drop_indices.add(i)
                    break

    cleaned = [item for i, item in enumerate(deduped) if i not in drop_indices]
    return {**payload, "cookies": cleaned}


def sanitize_storage_state_file(state_path: Path) -> bool:
    """原地原子净化 storage_state.json；有实际变更时返回 True。"""
    if not state_path.exists():
        return False
    try:
        raw_text = state_path.read_text(encoding="utf-8")
        data = json.loads(raw_text)
    except (OSError, UnicodeDecodeError, json.JSONDecodeError):
        return False
    if not isinstance(data, dict):
        return False
    cleaned = sanitize_storage_state(data)
    if cleaned == data:
        return False
    tmp = state_path.with_name(state_path.name + ".tmp")
    tmp.write_text(json.dumps(cleaned, ensure_ascii=False, indent=2), encoding="utf-8")
    if os.name == "posix":
        os.chmod(tmp, 0o600)
    os.replace(tmp, state_path)
    if os.name == "posix":
        os.chmod(state_path, 0o600)
    return True


def _detect_chromium() -> str | None:
    env_path = os.environ.get("ORBIT_CHROMIUM_PATH") or os.environ.get("CHROMIUM_PATH")
    if env_path and Path(env_path).exists():
        return env_path
    for cand in (
        "/usr/bin/chromium",
        "/usr/bin/chromium-browser",
        "/usr/bin/google-chrome",
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\BraveSoftware\Brave-Browser\Application\brave.exe",
    ):
        if Path(cand).exists():
            return cand
    return shutil.which("chromium") or shutil.which("google-chrome")


def _parse_proxy(proxy_url: str | None) -> dict[str, str] | None:
    if not proxy_url:
        return None
    u = urlparse(proxy_url)
    if not u.scheme or not u.hostname:
        return None
    server = f"{u.scheme}://{u.hostname}" + (f":{u.port}" if u.port else "")
    out: dict[str, str] = {"server": server}
    if u.username:
        out["username"] = u.username
    if u.password:
        out["password"] = u.password
    return out


class BrowserHandle:
    """暴露给插件的统一浏览器会话句柄。"""

    def __init__(self, *, engine: str, context: Any, state_path: Path | None, fallback_ua: str = "") -> None:
        self.engine = engine
        self.context = context
        self._state_path = state_path
        self._fallback_ua = fallback_ua
        self._cached_ua = ""
        self._pages: list[Any] = []

    def new_page(self) -> Any:
        page = self.context.new_page()
        self._pages.append(page)
        return page

    def open(self, url: str, *, wait_until: str = "domcontentloaded", timeout: int = 30000) -> Any:
        page = self.new_page()
        page.goto(url, wait_until=wait_until, timeout=timeout)
        if not self._cached_ua:
            try:
                self._cached_ua = str(page.evaluate("() => navigator.userAgent") or "").strip()
            except Exception:
                pass
        return page

    def post_form(
        self,
        url: str,
        form: dict[str, str],
        *,
        headers: dict[str, str] | None = None,
        timeout: int = 20000,
    ) -> Any:
        resp = self.context.request.post(url, form=form, headers=headers or {}, timeout=timeout)
        return resp.json()

    def detect_user_agent(self) -> str:
        candidates = list(reversed(self._pages))
        try:
            for p in getattr(self.context, "pages", []):
                if p not in candidates:
                    candidates.append(p)
        except Exception:
            pass
        for p in candidates:
            try:
                if hasattr(p, "is_closed") and p.is_closed():
                    continue
                ua = str(p.evaluate("() => navigator.userAgent") or "").strip()
                if ua:
                    self._cached_ua = ua
                    return ua
            except Exception:
                continue
        return self._cached_ua

    def save_state(self) -> None:
        if not self._state_path:
            return
        self._state_path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self._state_path.with_suffix(".tmp")
        self.context.storage_state(path=str(tmp))
        sanitize_storage_state_file(tmp)
        if os.name == "posix":
            os.chmod(tmp, 0o600)
        os.replace(tmp, self._state_path)
        if os.name == "posix":
            os.chmod(self._state_path, 0o600)

        # 同步持久化本次会话对应的真实浏览器引擎与 User-Agent，供后续纯 HTTP 指纹对齐复用
        profile_path = self._state_path.with_name("browser_profile.json")
        ua = self.detect_user_agent()
        if not ua and profile_path.exists():
            try:
                prev = json.loads(profile_path.read_text(encoding="utf-8"))
                if isinstance(prev, dict) and prev.get("engine") == self.engine and prev.get("user_agent"):
                    ua = str(prev["user_agent"]).strip()
            except Exception:
                pass
        if not ua:
            ua = self._fallback_ua
        prof_tmp = profile_path.with_suffix(".tmp")
        prof_payload = {
            "engine": self.engine,
            "user_agent": ua,
            "updated_at": time.time(),
        }
        prof_tmp.write_text(json.dumps(prof_payload, ensure_ascii=False, indent=2), encoding="utf-8")
        if os.name == "posix":
            os.chmod(prof_tmp, 0o600)
        os.replace(prof_tmp, profile_path)
        if os.name == "posix":
            os.chmod(profile_path, 0o600)


class BrowserManager:
    """按需拉起 Camoufox 或系统 Chromium，Linux 无头环境自动挂接 Xvfb，退出彻底释放内存。"""

    def __init__(
        self,
        *,
        engine: str = "camoufox",
        proxy_url: str | None = None,
        state_path: Path | None = None,
        headless: bool = True,
        user_agent: str = DEFAULT_UA,
        logger: Any = None,
    ) -> None:
        self.engine = (engine or "camoufox").lower()
        self.proxy_url = proxy_url
        self.state_path = state_path
        self.headless = headless
        self.user_agent = user_agent
        self._log = logger
        self._pw: Any = None
        self._browser: Any = None
        self._context: Any = None
        self._camoufox_cm: Any = None
        self._xvfb_proc: subprocess.Popen[bytes] | None = None
        self._old_display: str | None = None

    def _ensure_xvfb_if_linux(self) -> None:
        if os.name != "posix" or os.environ.get("DISPLAY"):
            return
        xvfb = shutil.which("Xvfb")
        if not xvfb:
            return
        display_num = 90 + (os.getpid() % 90)
        display = f":{display_num}"
        self._xvfb_proc = subprocess.Popen(
            [xvfb, display, "-screen", "0", "1280x900x24", "-nolisten", "tcp"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        self._old_display = os.environ.get("DISPLAY")
        os.environ["DISPLAY"] = display
        time.sleep(0.35)

    def __enter__(self) -> BrowserHandle:
        proxy_cfg = _parse_proxy(self.proxy_url)

        if self.engine == "camoufox":
            try:
                from camoufox.sync_api import Camoufox

                self._ensure_xvfb_if_linux()
                use_virtual = bool(self._xvfb_proc) or (os.name == "posix" and bool(os.environ.get("DISPLAY")))
                camo_kwargs: dict[str, Any] = {
                    "headless": False if use_virtual else self.headless,
                    "humanize": False,
                    "os": "linux",
                    "canvas_noise": False,
                    "geoip": False,
                    "i_know_what_im_doing": True,
                    "firefox_user_prefs": {
                        "fission.autostart": False,
                        "fission.webContentIsolationStrategy": 0,
                        "browser.tabs.remote.useCrossOriginOpenerPolicy": False,
                        "dom.ipc.processCount": 1,
                        "dom.ipc.contentProcessCount": 1,
                        "media.peerconnection.enabled": False,
                        "network.proxy.socks_remote_dns": True,
                    },
                }
                if proxy_cfg:
                    camo_kwargs["proxy"] = proxy_cfg
                self._camoufox_cm = Camoufox(**camo_kwargs)
                self._browser = self._camoufox_cm.__enter__()
                ctx_kwargs: dict[str, Any] = {
                    "viewport": {"width": 1280, "height": 860},
                    "locale": "zh-CN",
                    "timezone_id": "Asia/Shanghai",
                }
                if self.state_path and self.state_path.exists():
                    sanitize_storage_state_file(self.state_path)
                    ctx_kwargs["storage_state"] = str(self.state_path)
                self._context = self._browser.new_context(**ctx_kwargs)
                if self._log:
                    self._log.info("已启动 Camoufox 浏览器引擎")
                return BrowserHandle(engine="camoufox", context=self._context, state_path=self.state_path)
            except Exception as exc:
                if self._log:
                    self._log.warn(f"Camoufox 启动失败 ({exc})，自动回退至 Chromium 引擎")
                self._cleanup_camoufox()
                self.engine = "chromium"

        # Chromium 引擎
        from playwright.sync_api import sync_playwright

        self._pw = sync_playwright().start()
        launch_kwargs: dict[str, Any] = {
            "headless": self.headless,
            "args": [
                "--no-sandbox",
                "--disable-setuid-sandbox",
                "--disable-dev-shm-usage",
                "--disable-gpu",
                "--disable-blink-features=AutomationControlled",
                "--disable-extensions",
                "--no-first-run",
                "--mute-audio",
                "--window-size=1280,860",
            ],
        }
        exe = _detect_chromium()
        if exe:
            launch_kwargs["executable_path"] = exe
        if proxy_cfg:
            launch_kwargs["proxy"] = proxy_cfg

        self._browser = self._pw.chromium.launch(**launch_kwargs)
        ctx_kwargs = {
            "viewport": {"width": 1280, "height": 860},
            "locale": "zh-CN",
            "timezone_id": "Asia/Shanghai",
            "user_agent": self.user_agent,
        }
        if self.state_path and self.state_path.exists():
            sanitize_storage_state_file(self.state_path)
            ctx_kwargs["storage_state"] = str(self.state_path)
        self._context = self._browser.new_context(**ctx_kwargs)
        self._context.add_init_script(STEALTH_INIT_SCRIPT)
        if self._log:
            self._log.info(f"已启动 Chromium 浏览器引擎 ({exe or 'playwright-default'})")
        return BrowserHandle(
            engine="chromium",
            context=self._context,
            state_path=self.state_path,
            fallback_ua=self.user_agent,
        )

    def _cleanup_camoufox(self) -> None:
        if self._context is not None:
            try:
                self._context.close()
            except Exception:
                pass
            self._context = None
        if self._camoufox_cm is not None:
            try:
                self._camoufox_cm.__exit__(None, None, None)
            except Exception:
                pass
            self._camoufox_cm = None
            self._browser = None

    def __exit__(self, *_: object) -> None:
        self._cleanup_camoufox()
        if self._browser is not None:
            try:
                self._browser.close()
            except Exception:
                pass
            self._browser = None
        if self._pw is not None:
            try:
                self._pw.stop()
            except Exception:
                pass
            self._pw = None
        if self._xvfb_proc is not None:
            try:
                self._xvfb_proc.terminate()
                self._xvfb_proc.wait(timeout=3)
            except Exception:
                try:
                    self._xvfb_proc.kill()
                except Exception:
                    pass
            self._xvfb_proc = None
            if self._old_display is None:
                os.environ.pop("DISPLAY", None)
            else:
                os.environ["DISPLAY"] = self._old_display
