"""Cloudflare 全屏封闭 Shadow 盾定位、硬封禁快败、自愈刷新与浏览器指纹对齐回归测试。"""

from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest.mock import MagicMock, Mock, call

import pytest

from orbit_sdk.browser import BrowserHandle, sanitize_storage_state, sanitize_storage_state_file
from orbit_sdk.context import SessionStore, TaskContext, _normalize_curl_proxy, resolve_curl_impersonate
from orbit_sdk.solvers import _CHALLENGE_STATE_JS, _TURNSTILE_BOX_JS, Solvers

ROOT = Path(__file__).resolve().parents[1]


def _load_plugin(rel_path: str, mod_name: str) -> Any:
    p = ROOT / rel_path
    spec = importlib.util.spec_from_file_location(mod_name, p)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    sys.modules[mod_name] = mod
    spec.loader.exec_module(mod)
    return mod


class _DummyLog:
    def __init__(self) -> None:
        self.infos: list[str] = []
        self.warns: list[str] = []

    def info(self, msg: str) -> None:
        self.infos.append(msg)

    def warn(self, msg: str) -> None:
        self.warns.append(msg)

    warning = warn


def test_resolve_curl_impersonate_aligns_camoufox_and_chromium() -> None:
    targets = ["chrome124", "chrome131", "chrome146", "firefox133", "firefox135", "firefox144", "firefox147", "firefox160"]

    # 1) 已保存 Camoufox Firefox/146.0 UA -> 选 <=146 的最大 Firefox 指纹 (firefox144) 并原样透传 Firefox UA
    ff_ua = "Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0"
    imp, ua = resolve_curl_impersonate(engine="camoufox", user_agent=ff_ua, available_targets=targets)
    assert imp == "firefox144"
    assert ua == ff_ua

    # 2) 存量老会话（无保存 UA），但任务默认引擎是 camoufox -> 仍必须走 Firefox 指纹，绝不退回 chrome124
    imp_legacy, ua_legacy = resolve_curl_impersonate(engine="camoufox", user_agent="", available_targets=targets)
    assert imp_legacy == "firefox160"
    assert ua_legacy is None

    # 3) Chromium 会话：主版本一致时透传 UA，主版本不一致时不强覆写 UA（避免与 curl_cffi sec-ch-ua 版本分裂）
    ch_ua_131 = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    imp_ch_exact, ua_ch_exact = resolve_curl_impersonate(engine="chromium", user_agent=ch_ua_131, available_targets=targets)
    assert imp_ch_exact == "chrome131"
    assert ua_ch_exact == ch_ua_131

    ch_ua_134 = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36"
    imp_ch_near, ua_ch_near = resolve_curl_impersonate(engine="chromium", user_agent=ch_ua_134, available_targets=targets)
    assert imp_ch_near == "chrome131"
    assert ua_ch_near is None

    # 4) 显式指定 chrome 指纹但存有 Firefox UA 时，禁止混装跨家族 UA
    imp_force, ua_force = resolve_curl_impersonate(
        requested="chrome131",
        engine="camoufox",
        user_agent=ff_ua,
        available_targets=targets,
    )
    assert imp_force == "chrome131"
    assert ua_force is None

    # 5) SOCKS5 代理归一化为远端 DNS 解析的 socks5h://，避免双栈站点 IPv6 AAAA 触发 curl (97)
    assert _normalize_curl_proxy("socks5://127.0.0.1:7891") == "socks5h://127.0.0.1:7891"
    assert _normalize_curl_proxy("socks4://127.0.0.1:1080") == "socks4a://127.0.0.1:1080"
    assert _normalize_curl_proxy("http://127.0.0.1:7890") == "http://127.0.0.1:7890"


def test_browser_handle_persists_profile_and_context_reuses_it(tmp_path: Path) -> None:
    session_dir = tmp_path / "sess"
    state_path = session_dir / "storage_state.json"
    ff_ua = "Mozilla/5.0 (X11; Linux x86_64; rv:147.0) Gecko/20100101 Firefox/147.0"

    class FakePage:
        def is_closed(self) -> bool:
            return False

        def evaluate(self, expr: str) -> Any:
            assert "navigator.userAgent" in expr
            return ff_ua

    class FakeContext:
        pages: list[Any] = []

        def storage_state(self, *, path: str) -> None:
            Path(path).write_text(
                json.dumps(
                    {
                        "cookies": [
                            {
                                "name": "cf_clearance",
                                "value": "tok_xyz",
                                "domain": ".nodeseek.com",
                                "path": "/",
                                "expires": -1,
                            }
                        ],
                        "origins": [],
                    }
                ),
                encoding="utf-8",
            )

        def new_page(self) -> FakePage:
            return FakePage()

    handle = BrowserHandle(engine="camoufox", context=FakeContext(), state_path=state_path)
    handle.new_page()
    handle.save_state()

    store = SessionStore(session_dir)
    prof = store.load_browser_profile()
    assert prof["engine"] == "camoufox"
    assert prof["user_agent"] == ff_ua

    ctx = TaskContext(
        job_id="job-ns",
        job_name="NodeSeek",
        plugin_id="nodeseek",
        run_id="run-1",
        config={},
        secrets={},
        proxy_url=None,
        proxy_name="direct",
        session_dir=session_dir,
        screenshots_dir=tmp_path / "shots",
        default_engine="camoufox",
    )
    try:
        assert ctx.http.headers["User-Agent"] == ff_ua
        curl_sess = ctx.curl_session()
        try:
            assert str(curl_sess.impersonate).startswith("firefox")
            assert curl_sess.headers["User-Agent"] == ff_ua
        finally:
            curl_sess.close()
    finally:
        ctx.close()


def test_turnstile_fast_fails_on_waf_hard_block(monkeypatch) -> None:
    log = _DummyLog()
    solvers = Solvers(log)
    eval_calls = {"n": 0}

    class BlockedPage:
        url = "https://www.nodeseek.com/board"
        viewport_size = {"width": 1280, "height": 860}
        frames: list[Any] = []
        context = SimpleNamespace(cookies=lambda _urls=None: [])

        def evaluate(self, script: str) -> Any:
            eval_calls["n"] += 1
            assert script == _CHALLENGE_STATE_JS
            return {"isChallenge": False, "isHardBlock": True, "inputCount": 0, "tokenLen": 0}

    monkeypatch.setattr("orbit_sdk.solvers.time.sleep", lambda _s: None)
    assert solvers.turnstile(BlockedPage(), timeout=45.0) is False
    assert eval_calls["n"] == 1
    assert any("明确封禁" in w for w in log.warns)


def test_turnstile_clicks_zero_height_shadow_host_and_tolerates_nav_destroy(monkeypatch) -> None:
    log = _DummyLog()
    solvers = Solvers(log)
    clicks: list[tuple[float, float]] = []
    clock = {"t": 100.0}

    def fake_monotonic() -> float:
        return clock["t"]

    def fake_sleep(sec: float) -> None:
        clock["t"] += sec

    monkeypatch.setattr("orbit_sdk.solvers.time.monotonic", fake_monotonic)
    monkeypatch.setattr("orbit_sdk.solvers.time.sleep", fake_sleep)

    class ChallengePage:
        url = "https://www.nodeseek.com/board"
        viewport_size = {"width": 1280, "height": 860}
        main_frame = object()
        # 模拟全屏盾中 url="" 且 frame_element() 抛 adoptNode 错误的封闭 Shadow iframe
        frames = [
            main_frame,
            SimpleNamespace(url="", frame_element=lambda: (_ for _ in ()).throw(RuntimeError("Page.adoptNode failed"))),
        ]
        context = SimpleNamespace(cookies=lambda _urls=None: [])
        mouse = SimpleNamespace(
            move=lambda _x, _y: None,
            click=lambda x, y: clicks.append((x, y)),
        )
        phase = 0

        def evaluate(self, script: str, arg: Any = None) -> Any:
            if script == _TURNSTILE_BOX_JS:
                # 复刻线上 NodeSeek 全屏盾真实零高度宿主坐标 (192, 280, 300x65)
                return {"x": 192.0, "y": 280.0, "width": 300.0, "height": 65.0, "via": "shadow-host-zero"}
            assert script == _CHALLENGE_STATE_JS
            self.phase += 1
            if len(clicks) == 0:
                return {"isChallenge": True, "isHardBlock": False, "inputCount": 1, "tokenLen": 0}
            if self.phase == 5:
                # 模拟点击后验证通过、页面重定向瞬间的 Playwright 上下文销毁报错
                raise RuntimeError("Execution context was destroyed, most likely because of a navigation.")
            return {"isChallenge": False, "isHardBlock": False, "inputCount": 0, "tokenLen": 0}

    page = ChallengePage()
    assert solvers.turnstile(page, timeout=30.0) is True
    assert len(clicks) == 1
    cx, cy = clicks[0]
    # 复选框中心应在 (192+21, 280+32.5) = (213, 312.5) ± 2px 范围内
    assert 210.5 <= cx <= 215.5
    assert 310.5 <= cy <= 314.5
    assert any("via=shadow-host-zero" in m for m in log.infos)


def test_probe_checkbox_icon_distinguishes_spinner_and_ready_box() -> None:
    import io

    from PIL import Image, ImageDraw

    # 1) 绿色加载旋转圈 -> 返回 busy，禁止打断
    im_busy = Image.new("RGB", (44, 65), (250, 250, 250))
    d1 = ImageDraw.Draw(im_busy)
    d1.ellipse([12, 22, 30, 40], outline=(34, 177, 76), width=3)
    buf_busy = io.BytesIO()
    im_busy.save(buf_busy, format="PNG")

    class BusyClipPage:
        def screenshot(self, *, clip: dict[str, int]) -> bytes:
            assert clip["width"] == 44
            return buf_busy.getvalue()

    st_busy, center_busy = Solvers._probe_checkbox_icon(BusyClipPage(), {"x": 192, "y": 280, "width": 300, "height": 65})
    assert st_busy == "busy"
    assert center_busy is None

    # 2) 未勾选深灰空心正方形复选框 (9..31, 21..43) -> 返回 ready 与精确屏幕中心 (192+20, 280+32) = (212, 312)
    im_ready = Image.new("RGB", (44, 65), (250, 250, 250))
    d2 = ImageDraw.Draw(im_ready)
    d2.rectangle([9, 21, 31, 43], outline=(105, 105, 105), width=2)
    buf_ready = io.BytesIO()
    im_ready.save(buf_ready, format="PNG")

    class ReadyClipPage:
        def screenshot(self, *, clip: dict[str, int]) -> bytes:
            return buf_ready.getvalue()

    st_ready, center_ready = Solvers._probe_checkbox_icon(ReadyClipPage(), {"x": 192, "y": 280, "width": 300, "height": 65})
    assert st_ready == "ready"
    assert center_ready == (212.0, 312.0)


def test_turnstile_reloads_once_when_fresh_cf_clearance_stalls(monkeypatch) -> None:
    log = _DummyLog()
    solvers = Solvers(log)
    clock = {"t": 500.0}
    reloaded = {"n": 0}

    monkeypatch.setattr("orbit_sdk.solvers.time.monotonic", lambda: clock["t"])
    monkeypatch.setattr("orbit_sdk.solvers.time.sleep", lambda s: clock.__setitem__("t", clock["t"] + s))

    class StalledClearancePage:
        url = "https://www.nodeseek.com/board"
        viewport_size = {"width": 1280, "height": 860}
        main_frame = object()
        frames = [main_frame]
        mouse = SimpleNamespace(move=lambda _x, _y: None, click=lambda _x, _y: None)

        def __init__(self) -> None:
            self.cookie_val = "old_token"
            self.context = SimpleNamespace(
                cookies=lambda _urls=None: [{"name": "cf_clearance", "value": self.cookie_val}]
            )

        def reload(self, **_kwargs: Any) -> None:
            reloaded["n"] += 1

        def evaluate(self, script: str, arg: Any = None) -> Any:
            if script == _TURNSTILE_BOX_JS:
                self.cookie_val = "fresh_token_after_click"
                return {"x": 192.0, "y": 280.0, "width": 300.0, "height": 65.0, "via": "shadow-host-zero"}
            if reloaded["n"] >= 1:
                return {"isChallenge": False, "isHardBlock": False, "inputCount": 0, "tokenLen": 0}
            return {"isChallenge": True, "isHardBlock": False, "inputCount": 1, "tokenLen": 0}

    assert solvers.turnstile(StalledClearancePage(), timeout=35.0) is True
    assert reloaded["n"] == 1
    assert any("执行刷新放行" in m for m in log.infos)


def test_turnstile_dom_js_on_real_chromium_headless_dom() -> None:
    """在真实浏览器 DOM 引擎中验证 _CHALLENGE_STATE_JS 与 _TURNSTILE_BOX_JS 的几何与边界规则。"""
    from orbit_sdk.browser import BrowserManager

    # 复刻今天实测抓到的 Cloudflare 全屏挑战页 DOM 结构（含 h1 标题、main-content 与 0 高度 Shadow 宿主）
    interstitial_html = """<!DOCTYPE html>
    <html>
    <head><title>请稍候…</title>
    <style>
      html, body { margin: 0; padding: 0; }
      .main-wrapper { width: 1280px; }
      .main-content { margin-left: 160px; margin-top: 128px; width: 960px; }
      .heading-row { margin-left: 32px; width: 896px; height: 50px; }
      h1 { margin: 0; width: 247px; height: 50px; }
      p.desc { margin: 16px 0 24px 32px; height: 62px; }
      .shadow-host-wrap { margin-left: 32px; width: 896px; height: 0; }
      .footer { margin-left: 160px; margin-top: 400px; width: 300px; height: 70px; }
    </style></head>
    <body>
      <div class="main-wrapper">
        <div class="main-content">
          <div class="heading-row"><h1>www.nodeseek.com</h1></div>
          <p class="desc">正在进行安全验证。本网站使用安全服务防护恶意自动程序。</p>
          <div class="shadow-host-wrap" id="_cf_host">
            <div>
              <input type="hidden" id="cf-chl-widget-dqnb0_response" name="cf-turnstile-response" value="" />
            </div>
          </div>
        </div>
        <div class="footer">Cloudflare Ray ID</div>
      </div>
    </body></html>"""

    hard_block_html = """<!DOCTYPE html>
    <html><head><title>Attention Required! | Cloudflare</title></head>
    <body><h1>Sorry, you have been blocked</h1><p>Cloudflare Ray ID: 999999</p></body></html>"""

    embedded_login_html = """<!DOCTYPE html>
    <html><head><title>Sign In - NodeSeek</title></head>
    <body style="margin:0">
      <form style="margin: 120px 200px;">
        <div style="width: 300px; height: 65px;">
          <input type="hidden" name="cf-turnstile-response" value="" />
        </div>
      </form>
    </body></html>"""

    with BrowserManager(engine="chromium", headless=True) as br:
        page = br.new_page()

        page.set_content(interstitial_html)
        st = page.evaluate(_CHALLENGE_STATE_JS)
        box = page.evaluate(_TURNSTILE_BOX_JS, True)
        assert st["isChallenge"] is True
        assert st["isHardBlock"] is False
        assert st["inputCount"] == 1
        assert box is not None
        assert box["via"] == "shadow-host-zero"
        assert box["x"] == 192
        assert box["width"] == 300 and box["height"] == 65

        page.set_content(hard_block_html)
        st_blk = page.evaluate(_CHALLENGE_STATE_JS)
        assert st_blk["isHardBlock"] is True
        assert st_blk["isChallenge"] is False

        page.set_content(embedded_login_html)
        st_emb = page.evaluate(_CHALLENGE_STATE_JS)
        box_emb = page.evaluate(_TURNSTILE_BOX_JS, False)
        assert st_emb["isChallenge"] is False
        assert st_emb["isHardBlock"] is False
        assert st_emb["hasTurnstileDom"] is True
        assert st_emb["hasActiveTurnstile"] is True
        assert st_emb["inputCount"] == 1
        assert box_emb is not None
        assert box_emb["via"] == "input-box"
        assert box_emb["x"] == 200 and box_emb["y"] == 120

        # SPA 已登录页残留全局 <script src=".../turnstile/v0/api.js"> 或 display:none 隐藏登录弹窗，hasActiveTurnstile 必须为 False 以在 3s 准时放行
        spa_residual_html = """<!DOCTYPE html>
        <html><head><title>个人中心 - 点115</title>
        <script src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit"></script>
        </head><body>
          <div>当前 1,467 积分</div>
          <div style="display:none"><div class="cf-turnstile" style="width:300px;height:65px"><input type="hidden" name="cf-turnstile-response" value="" /></div></div>
        </body></html>"""
        page.set_content(spa_residual_html)
        st_spa = page.evaluate(_CHALLENGE_STATE_JS)
        assert st_spa["isChallenge"] is False
        assert st_spa["hasTurnstileDom"] is True
        assert st_spa["hasActiveTurnstile"] is False

        # 论坛长正文帖子列表碰巧含 "Error 1020" / "正在进行安全验证" 讨论贴，绝不能误判为封禁或全屏盾
        forum_board_html = (
            "<!DOCTYPE html><html><head><title>NodeSeek - 技术社区</title></head><body>"
            "<div>帖子1：遇到 Cloudflare Error 1020 和 You have been blocked 怎么排查？</div>"
            "<div>帖子2：最近打开总显示正在进行安全验证 / Verify you are human</div>"
            + ("<p>论坛正常帖子讨论内容填充段落，确保属于真实已渲染长正文页面。</p>" * 40)
            + "</body></html>"
        )
        page.set_content(forum_board_html)
        st_forum = page.evaluate(_CHALLENGE_STATE_JS)
        assert st_forum["isChallenge"] is False
        assert st_forum["isHardBlock"] is False
        assert st_forum["hasTurnstileDom"] is False
        assert page.evaluate(_TURNSTILE_BOX_JS, False) is None

        # 窄表单 (<500px) 内嵌零高度 Turnstile 宿主，绝不能越级爬到包含密码框的 <form>
        narrow_form_html = """<!DOCTYPE html>
        <html><head><title>Login</title></head><body style="margin:0">
          <form style="margin: 80px 100px; width: 340px; height: 110px;">
            <input type="text" name="user" style="height: 36px;" />
            <div class="cf-turnstile" style="margin-top: 14px; width: 300px; height: 0;">
              <input type="hidden" name="cf-turnstile-response" value="" />
            </div>
          </form>
        </body></html>"""
        page.set_content(narrow_form_html)
        box_narrow = page.evaluate(_TURNSTILE_BOX_JS, False)
        assert box_narrow is not None
        assert box_narrow["y"] > 100  # 落在 .cf-turnstile 宿主而非顶部 y=80 的 <form>


def test_normal_page_never_clicks_and_colored_theme_breaks_busy_lock(monkeypatch, tmp_path: Path) -> None:
    log = _DummyLog()
    solvers = Solvers(log)
    clock = {"t": 1000.0}
    monkeypatch.setattr("orbit_sdk.solvers.time.monotonic", lambda: clock["t"])
    monkeypatch.setattr("orbit_sdk.solvers.time.sleep", lambda s: clock.__setitem__("t", clock["t"] + s))

    # 1) 无盾正常页在 3s 观察期内绝不能调用 _click_turnstile_once
    click_attempts = {"n": 0}

    class CleanBoardPage:
        url = "https://www.nodeseek.com/board"
        frames: list[Any] = []
        context = SimpleNamespace(cookies=lambda _urls=None: [])

        def evaluate(self, _script: str, *_args: Any) -> Any:
            return {"isChallenge": False, "isHardBlock": False, "hasTurnstileDom": False, "inputCount": 0, "tokenLen": 0}

    monkeypatch.setattr(solvers, "_click_turnstile_once", lambda *_a, **_kw: (click_attempts.__setitem__("n", click_attempts["n"] + 1) or "x"))
    assert solvers.turnstile(CleanBoardPage(), timeout=15.0) is True
    assert click_attempts["n"] == 0

    # 2) 彩色背景登录页若图标持续判 busy 超过 9s，必须自动破冰执行点击而不死锁到超时
    solvers2 = Solvers(log)
    clicks2: list[tuple[float, float]] = []

    class ColoredThemeLoginPage:
        url = "https://m.dian115.com/login"
        viewport_size = {"width": 1280, "height": 860}
        main_frame = object()
        frames = [main_frame]
        context = SimpleNamespace(cookies=lambda _urls=None: [])
        mouse = SimpleNamespace(move=lambda _x, _y: None, click=lambda x, y: clicks2.append((x, y)))

        def screenshot(self, *, clip: dict[str, int]) -> bytes:
            import io

            from PIL import Image

            im = Image.new("RGB", (clip["width"], clip["height"]), (40, 90, 220))
            buf = io.BytesIO()
            im.save(buf, format="PNG")
            return buf.getvalue()

        def evaluate(self, script: str, *_args: Any) -> Any:
            if script == _TURNSTILE_BOX_JS:
                return {"x": 200.0, "y": 300.0, "width": 300.0, "height": 65.0, "via": "input-box"}
            if len(clicks2) >= 1:
                return {"isChallenge": False, "isHardBlock": False, "hasTurnstileDom": True, "hasActiveTurnstile": True, "inputCount": 1, "tokenLen": 512}
            return {"isChallenge": False, "isHardBlock": False, "hasTurnstileDom": True, "hasActiveTurnstile": True, "inputCount": 1, "tokenLen": 0}

    assert solvers2.turnstile(ColoredThemeLoginPage(), timeout=30.0) is True
    assert len(clicks2) == 1

    # 3) SessionStore.clear_browser_profile 清理急救导入前的残留浏览器画像
    store = SessionStore(tmp_path / "rescue_sess")
    store.save_browser_profile(engine="camoufox", user_agent="Mozilla/5.0 Firefox/159.0")
    assert store.load_browser_profile()["engine"] == "camoufox"
    store.clear_browser_profile()
    assert store.load_browser_profile() == {}


def test_nodeseek_http_detects_html_challenge_cleanly() -> None:
    ns = _load_plugin("tasks/nodeseek/plugin.py", "nodeseek_under_test")

    class FakeCurl:
        def post(self, *_args: Any, **_kwargs: Any) -> Any:
            return SimpleNamespace(
                status_code=200,
                text="<html><head><title>Just a moment...</title></head><body>正在进行安全验证</body></html>",
                json=lambda: (_ for _ in ()).throw(AssertionError("should not parse HTML challenge as JSON")),
            )

        def close(self) -> None:
            pass

    ctx = SimpleNamespace(curl_session=lambda: FakeCurl())
    ok, msg, need_browser = ns._try_http_attendance(ctx, {"session": "1"}, False)
    assert ok is False
    assert need_browser is True
    assert "Cloudflare" in msg

    class ExpiredCurl:
        def post(self, *_args: Any, **_kwargs: Any) -> Any:
            return SimpleNamespace(
                status_code=500,
                text='{"message":"USER NOT FOUND","status":404,"success":false}',
                json=lambda: {"message": "USER NOT FOUND", "status": 404, "success": False},
            )

        def close(self) -> None:
            pass

    ok2, msg2, need_br2 = ns._try_http_attendance(SimpleNamespace(curl_session=lambda: ExpiredCurl()), {"session": "old"}, False)
    assert ok2 is False
    assert need_br2 is True
    assert "USER NOT FOUND" in msg2


@pytest.mark.parametrize("method", ["get", "post"])
def test_nodeseek_http_rate_limit_stops_run(method: str) -> None:
    ns = _load_plugin("tasks/nodeseek/plugin.py", "nodeseek_under_test")
    ctx = Mock(config={}, secrets={})
    ctx.session.load_cookies_dict.return_value = {"sid": "offline"}
    curl = ctx.curl_session.return_value
    curl.get.return_value.status_code = 429 if method == "get" else 204
    curl.post.return_value.status_code = 429
    result = ns.run(ctx)
    assert result.status == "failed" and not result.cooldown
    assert result.summary == "触发频率限制 (HTTP 429)"
    assert curl.post.call_count == int(method == "post")
    ctx.browser.assert_not_called()


@pytest.mark.parametrize(
    ("status", "message", "two_factor"),
    [(200, "尝试次数过多", False), (403, "Too many attempts", False), (429, "限流", False), (400, "验证码错误", True)],
)
def test_nodeseek_login_failure_counts_once(status: int, message: str, two_factor: bool) -> None:
    ns = _load_plugin("tasks/nodeseek/plugin.py", "nodeseek_under_test")
    ctx = Mock()
    ctx.solvers.totp.return_value = "123456"
    ctx.save_screenshot.return_value = "login.png"
    page = Mock(url="https://offline.invalid/signIn.html")
    page.goto.return_value = None
    page.evaluate.side_effect = [False, {"hasActiveTurnstile": True, "tokenLen": 0}]
    page.locator.return_value.count.return_value = 1  # 登录被拒绝时仍可能残留 2FA 输入框
    replies = [(status, {"message": f"{message} account@example.com secret-pwd"})]
    if two_factor:
        replies.insert(0, (200, {"need2FA": True}))

    def submit():
        http, data = replies.pop(0)
        callback = page.on.call_args.args[1]
        callback(SimpleNamespace(url="/api/account/signIn", status=http, json=lambda: data))

    button = page.locator.return_value.first
    button.click.side_effect = submit
    ok, result = ns._login_in_browser(ctx, page, "account@example.com", "secret-pwd", "test-key")
    assert not ok and result.status == "failed" and not result.cooldown
    assert result.screenshot == "login.png"
    assert f"HTTP {status}" in result.summary and message in result.summary
    assert "secret-pwd" not in result.summary and "account@example.com" not in result.summary
    ctx.log.warn.assert_called_once_with(result.summary)
    assert button.click.call_count == (2 if two_factor else 1)
    assert ctx.solvers.turnstile.call_count == button.click.call_count


@pytest.mark.parametrize(
    ("status", "body", "expected_ok"),
    [(200, {"success": True}, True), (302, None, True), (200, {"success": False}, False), (429, None, False)],
)
def test_nodeseek_login_response_before_navigation(status: int, body: dict | None, expected_ok: bool) -> None:
    ns = _load_plugin("tasks/nodeseek/plugin.py", "nodeseek_under_test")
    ctx = Mock()
    page = Mock(url="https://offline.invalid/signIn.html")
    page.goto.return_value = None
    page.evaluate.return_value = False
    page.locator.return_value.count.return_value = 0
    response = Mock(url="/api/account/signIn", status=status)
    if body is None:
        response.json.side_effect = RuntimeError("响应体不可读")
    else:
        response.json.return_value = body
    parsed_before_navigation = []

    def submit():
        page.on.call_args.args[1](response)
        parsed_before_navigation.append(response.json.call_count)
        page.url = "https://offline.invalid/board"
        response.json.side_effect = RuntimeError("原文档已销毁")

    page.locator.return_value.first.click.side_effect = submit
    if status == 429:
        page.remove_listener.side_effect = RuntimeError("页面已关闭")
    ok, error = ns._login_in_browser(ctx, page, "offline", "secret-pwd")
    assert parsed_before_navigation == [1]
    assert ok is expected_ok
    if expected_ok:
        assert error is None
        assert page.wait_for_timeout.call_args == call(1500)
    else:
        assert error.status == "failed" and f"HTTP {status}" in error.summary


def test_nodeseek_board_login_signals_and_session_save(monkeypatch) -> None:
    from orbit_sdk.browser import BrowserManager

    ns = _load_plugin("tasks/nodeseek/plugin.py", "nodeseek_under_test")
    ctx = MagicMock(config={}, secrets={"account": "offline", "password": "offline"})
    ctx.session.load_cookies_dict.return_value = {}
    br = ctx.browser.return_value.__enter__.return_value
    login = Mock(return_value=(True, None))
    monkeypatch.setattr(ns, "_login_in_browser", login)
    record = Mock(return_value="今日签到获得 5 个鸡腿")
    monkeypatch.setattr(ns, "_fetch_board_record_in_page", record)

    with BrowserManager(engine="chromium", headless=True) as browser:
        page = browser.new_page()
        page.context.set_offline(True)
        br.open.return_value = page
        monkeypatch.setattr(page, "wait_for_timeout", lambda ms: None)
        footer = '<footer><a href="/signIn.html">登录</a></footer>'
        page.set_content("登录后签到" + footer)
        assert ns.run(ctx).summary == record.return_value
        ctx.session.save_from_browser.assert_called_once_with(br)

        record.return_value = None
        page.set_content("今日签到获得鸡腿 8 个" + footer)
        assert "8 个鸡腿" in ns.run(ctx).summary
        page.set_content(
            '<div id="nsk-head"><a href="/signIn.html">登录</a></div>'
            '<button class="btn" onclick="this.textContent=\'今日签到获得鸡腿 9 个\'">试试手气</button>' + footer
        )
        assert "9 个鸡腿" in ns.run(ctx).summary
        login.assert_not_called()

        register = '<button class="btn" onclick="this.textContent=\'误点注册\'">注册</button>'
        header = '<div id="nsk-head"><a href="/signIn.html">登录</a></div>'
        page.set_content("今日还未签到" + header + register)
        monkeypatch.setattr(page, "wait_for_selector", Mock(side_effect=TimeoutError))
        assert "未找到签到按钮" in ns.run(ctx).summary
        assert page.locator("button").inner_text() == "注册"
        login.assert_not_called()

        ctx.reset_mock()
        ctx.goto.side_effect = TimeoutError
        monkeypatch.setattr(page, "goto", ctx.goto)
        page.set_content(header + register)
        assert ns.run(ctx).status == "failed"
        login.assert_called_once()

        login.reset_mock()
        ctx.reset_mock()
        page.set_content("登录后签到" + register + '<button class="btn">领取鸡腿</button>')
        assert ns.run(ctx).status == "failed"
        login.assert_called_once()
        assert ctx.mock_calls.index(call.session.save_from_browser(br)) < ctx.mock_calls.index(
            call.goto(f"{ns.BASE_URL}/board", wait_until="domcontentloaded", timeout=25000)
        )


def test_sanitize_storage_state_dedups_cf_and_stale_wildcard_cookies(tmp_path: Path) -> None:
    now = 1_800_000_000.0
    raw = {
        "cookies": [
            # 手动导入的泛域旧认证 Cookie（expires=-1, httpOnly=False）
            {"name": "session", "value": "old_sess", "domain": ".nodeseek.com", "path": "/", "expires": -1, "httpOnly": False},
            {"name": "smac", "value": "old_smac", "domain": ".nodeseek.com", "path": "/", "expires": -1, "httpOnly": False},
            {"name": "fog", "value": "keep_fog", "domain": ".nodeseek.com", "path": "/", "expires": -1, "httpOnly": False},
            # CHIPS Partitioned 导致的两条重复 cf_clearance + 瞬态 __cf_ob
            {"name": "cf_clearance", "value": "cf_old", "domain": ".nodeseek.com", "path": "/", "expires": now + 100, "httpOnly": True},
            {"name": "__cf_ob", "value": "ob_1", "domain": "www.nodeseek.com", "path": "/cdn-cgi/challenge-platform", "expires": -1},
            # 浏览器真实重登下发的 host-only 新 Cookie
            {"name": "session", "value": "new_sess", "domain": "www.nodeseek.com", "path": "/", "expires": now + 86400, "httpOnly": True},
            {"name": "smac", "value": "new_smac", "domain": "www.nodeseek.com", "path": "/", "expires": now + 86400, "httpOnly": False},
            {"name": "cf_clearance", "value": "cf_new", "domain": ".nodeseek.com", "path": "/", "expires": now + 3600, "httpOnly": True},
            {"name": "__cf_ob", "value": "ob_2", "domain": "www.nodeseek.com", "path": "/cdn-cgi/challenge-platform", "expires": -1},
            # 已过期 Cookie 应被清理
            {"name": "expired_ck", "value": "dead", "domain": "www.nodeseek.com", "path": "/", "expires": now - 10},
            # 兄弟子域合法同名 Cookie 绝不能被误合并
            {"name": "acw_tc", "value": "v1", "domain": "captchaapi.115.com", "path": "/", "expires": now + 600},
            {"name": "acw_tc", "value": "v2", "domain": "act.115.com", "path": "/", "expires": now + 600},
            # 两个都有真实过期时间的父子域合法 Cookie 不应误删
            {"name": "theme", "value": "dark", "domain": ".example.com", "path": "/", "expires": now + 600, "httpOnly": False},
            {"name": "theme", "value": "light", "domain": "app.example.com", "path": "/", "expires": now + 600, "httpOnly": False},
        ],
        "origins": [{"origin": "https://www.nodeseek.com", "localStorage": []}],
    }

    cleaned = sanitize_storage_state(raw, now=now)
    pairs = [(c["name"], c["domain"], c["value"]) for c in cleaned["cookies"]]
    assert ("session", "www.nodeseek.com", "new_sess") in pairs
    assert ("session", ".nodeseek.com", "old_sess") not in pairs
    assert ("smac", "www.nodeseek.com", "new_smac") in pairs
    assert ("smac", ".nodeseek.com", "old_smac") not in pairs
    assert ("fog", ".nodeseek.com", "keep_fog") in pairs
    assert ("cf_clearance", ".nodeseek.com", "cf_new") in pairs
    assert ("cf_clearance", ".nodeseek.com", "cf_old") not in pairs
    assert all(name != "__cf_ob" for name, _, _ in pairs)
    assert all(name != "expired_ck" for name, _, _ in pairs)
    assert ("acw_tc", "captchaapi.115.com", "v1") in pairs
    assert ("acw_tc", "act.115.com", "v2") in pairs
    assert ("theme", ".example.com", "dark") in pairs
    assert ("theme", "app.example.com", "light") in pairs
    assert cleaned["origins"] == raw["origins"]

    # 文件原地净化幂等性验证
    st_file = tmp_path / "storage_state.json"
    st_file.write_text(json.dumps(raw), encoding="utf-8")
    assert sanitize_storage_state_file(st_file) is True
    assert sanitize_storage_state_file(st_file) is False


def test_turnstile_clears_stale_cf_cookies_on_interstitial(monkeypatch) -> None:
    log = _DummyLog()
    solvers = Solvers(log)
    clock = {"t": 200.0}
    monkeypatch.setattr("orbit_sdk.solvers.time.monotonic", lambda: clock["t"])
    monkeypatch.setattr("orbit_sdk.solvers.time.sleep", lambda s: clock.__setitem__("t", clock["t"] + s))

    cleared_names: list[str] = []
    cookies_store = [{"name": "cf_clearance", "value": "stale_non_partitioned"}, {"name": "__cf_ob", "value": "old_ob"}]

    class InterstitialWithStaleCfPage:
        url = "https://www.nodeseek.com/board"
        viewport_size = {"width": 1280, "height": 860}
        main_frame = object()
        frames = [main_frame]
        mouse = SimpleNamespace(move=lambda _x, _y: None, click=lambda _x, _y: None)

        def __init__(self) -> None:
            self.clicks = 0
            self.context = SimpleNamespace(
                cookies=lambda _urls=None: list(cookies_store),
                clear_cookies=self._clear_cookies,
            )

        def _clear_cookies(self, *, name: str) -> None:
            cleared_names.append(name)
            cookies_store[:] = [c for c in cookies_store if c["name"] != name]

        def evaluate(self, script: str, arg: Any = None) -> Any:
            if script == _TURNSTILE_BOX_JS:
                self.clicks += 1
                cookies_store.append({"name": "cf_clearance", "value": "fresh_partitioned"})
                return {"x": 192.0, "y": 280.0, "width": 300.0, "height": 65.0, "via": "shadow-host-zero"}
            if self.clicks >= 1:
                return {"isChallenge": False, "isHardBlock": False, "inputCount": 0, "tokenLen": 0}
            return {"isChallenge": True, "isHardBlock": False, "inputCount": 1, "tokenLen": 0}

    assert solvers.turnstile(InterstitialWithStaleCfPage(), timeout=30.0) is True
    assert cleared_names == ["cf_clearance", "__cf_ob"]
    assert [c["value"] for c in cookies_store] == ["fresh_partitioned"]
    assert any("清理失效的旧 cf_clearance" in m for m in log.infos)
