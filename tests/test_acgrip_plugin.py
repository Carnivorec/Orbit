"""Anime 字幕论坛 (bbs.acgrip.com) 插件单元测试：覆盖账密登录、DSU 签到、30 天红包状态机与 CF 回退。"""

from __future__ import annotations

import hashlib
import importlib.util
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

PLUGIN_PATH = Path(__file__).resolve().parents[1] / "tasks" / "acgrip" / "plugin.py"
_SPEC = importlib.util.spec_from_file_location("acgrip_plugin_under_test", PLUGIN_PATH)
assert _SPEC and _SPEC.loader
acgrip = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(acgrip)


ANON_SIGN_HTML = """
<html><head><title>提示信息 - Anime字幕论坛 - Powered by Discuz!</title></head>
<script>var discuz_uid = '0', cookiepre = '3RQm_2132_';</script>
<body>您需要先登录才能继续本操作</body></html>
"""

LOGIN_PAGE_HTML = """
<html><head><title>登录 - Anime字幕论坛 - Powered by Discuz!</title></head>
<script>var discuz_uid = '0';</script>
<body>
<form method="post" name="login" id="loginform_LSu3a"
 onsubmit="pwmd5('password3_LSu3a');pwdclear = 1;ajaxpost('loginform_LSu3a', 'returnmessage_LSu3a', 'returnmessage_LSu3a', 'onerror');return false;"
 action="member.php?mod=logging&amp;action=login&amp;loginsubmit=yes&amp;loginhash=LSu3a">
<input type="hidden" name="formhash" value="6e8bbf14">
<input type="hidden" name="referer" value="https://bbs.acgrip.com/dsu_paulsign-sign.html">
<select name="loginfield"><option value="username">用户名</option><option value="email">Email</option></select>
<input type="text" name="username" value="">
<input type="password" id="password3_LSu3a" name="password">
<select name="questionid"><option value="0">未设置</option><option value="1">母亲的名字</option></select>
<input type="text" name="answer" value="">
<input type="checkbox" name="cookietime" value="2592000">
<button type="submit" name="loginsubmit" value="true">登录</button>
</form>
<script src="static/js/md5.js?ogC" type="text/javascript"></script>
</body></html>
"""

UNSIGNED_PAGE_HTML = """
<html><head><title>每日签到 - Anime字幕论坛</title></head>
<script>var discuz_uid = '45963', cookiepre = '3RQm_2132_';</script>
<body>
<form id="qiandao" method="post" action="plugin.php?id=dsu_paulsign:sign&amp;operation=qiandao&amp;infloat=1">
<input type="hidden" name="formhash" value="9c632a4d">
<input type="radio" name="qdxq" value="kx">
<input type="radio" name="qdmode" value="3">
</form>
<div>签到服务台 Carnivore , 您累计已签到: 110 天 您本月已累计签到:0 天 【今天未签到】
您目前获得的总奖励为:活跃度 5683 , 上次获得的奖励为:活跃度 16 . 您目前的等级: [LV.6]常住居民II .</div>
</body></html>
"""

SIGNED_PAGE_HTML = """
<html><head><title>每日签到 - Anime字幕论坛</title></head>
<script>var discuz_uid = '45963', cookiepre = '3RQm_2132_';</script>
<body>
<div>您今天已经签到过了或者签到时间还未开始</div>
<div>签到服务台 Carnivore , 您累计已签到: 111 天 您本月已累计签到:1 天 【今天已签到】
您目前获得的总奖励为:活跃度 5710 , 上次获得的奖励为:活跃度 27 . 您目前的等级: [LV.6]常住居民II .</div>
</body></html>
"""

TASK_COOLDOWN_HTML = """
<html><head><title>任务 - Anime字幕论坛</title></head>
<script>var discuz_uid = '45963';</script>
<body>
<h1 class="xs2 ptm pbm">红包类任务</h1>
<table class="tfm">
<tr><th class="bbda">奖励</th><td class="bbda xi1">积分 活跃度 8888 </td></tr>
</table>
<p class="xg2 mbn">完成于<span title="2026-12-29 14:02">半小时前</span> &nbsp; 2027-1-28 00:00 后可以再次申请</p>
<a href="javascript:;" onclick="doane(event);showDialog('2027-1-28 00:00 后可以再次申请')">
<img src="static/image/task/disallow.gif" title="2027-1-28 00:00 后可以再次申请"></a>
</body></html>
"""

TASK_CAN_APPLY_HTML = """
<html><head><title>任务 - Anime字幕论坛</title></head>
<script>var discuz_uid = '45963';</script>
<body>
<h1 class="xs2 ptm pbm">红包类任务</h1>
<table class="tfm">
<tr><th class="bbda">奖励</th><td class="bbda xi1">积分 活跃度 8888 </td></tr>
</table>
<a href="home.php?mod=task&amp;do=apply&amp;id=1"><img src="static/image/task/apply.gif" alt="立即申请"></a>
</body></html>
"""

TASK_CAN_DRAW_HTML = """
<html><head><title>任务 - Anime字幕论坛</title></head>
<script>var discuz_uid = '45963';</script>
<body>
<h1 class="xs2 ptm pbm">红包类任务</h1>
<table class="tfm">
<tr><th class="bbda">奖励</th><td class="bbda xi1">积分 活跃度 8888 </td></tr>
</table>
<a href="home.php?mod=task&amp;do=draw&amp;id=1"><img src="static/image/task/reward.gif" alt="领取奖励"></a>
</body></html>
"""


def test_parse_login_form_and_pwmd5() -> None:
    parsed = acgrip._parse_login_form(LOGIN_PAGE_HTML, "https://bbs.acgrip.com")
    assert parsed["found"] is True
    assert parsed["formhash"] == "6e8bbf14"
    assert parsed["uses_pwmd5"] is True
    assert parsed["has_captcha"] is False
    assert parsed["action_url"] == "https://bbs.acgrip.com/member.php?mod=logging&action=login&loginsubmit=yes&loginhash=LSu3a"
    assert acgrip._discuz_pwmd5("P@ssw0rd!") == hashlib.md5(b"P@ssw0rd!").hexdigest()
    assert acgrip._resolve_loginfield("auto", "user@example.com") == "email"
    assert acgrip._resolve_loginfield("auto", "Carnivore") == "username"


def test_parse_sign_page_and_submit_responses() -> None:
    unsigned = acgrip._parse_sign_page(UNSIGNED_PAGE_HTML, "https://bbs.acgrip.com")
    assert unsigned["has_form"] is True
    assert unsigned["already_signed"] is False
    assert unsigned["formhash"] == "9c632a4d"
    assert unsigned["stats"]["total_days"] == "110"
    assert unsigned["stats"]["last_reward"] == "活跃度 16"

    signed = acgrip._parse_sign_page(SIGNED_PAGE_HTML, "https://bbs.acgrip.com")
    assert signed["has_form"] is False
    assert signed["already_signed"] is True
    assert signed["stats"]["total_days"] == "111"

    xml_ok = '<?xml version="1.0" encoding="utf-8"?><root><![CDATA[<div class="c">恭喜你签到成功!获得随机奖励 活跃度 27 .</div>]]></root>'
    assert acgrip._parse_sign_submit_response(xml_ok) == ("signed", "活跃度 27")

    xml_dup = '<?xml version="1.0" encoding="utf-8"?><root><![CDATA[您今日已经签到，请明天再来！]]></root>'
    assert acgrip._parse_sign_submit_response(xml_dup)[0] == "already"

    xml_err = '<?xml version="1.0" encoding="utf-8"?><root><![CDATA[来路请求不正确，无法提交]]></root>'
    assert acgrip._parse_sign_submit_response(xml_err)[0] == "failed"


def test_parse_task_view_states() -> None:
    cd = acgrip._parse_task_view(TASK_COOLDOWN_HTML, task_id=1)
    assert cd["state"] == "cooldown"
    assert cd["title"] == "红包类任务"
    assert cd["reward"] == "活跃度 8888"
    assert cd["next_time"] == "2027-1-28 00:00"
    assert cd["last_done"] == "2026-12-29 14:02"

    ca = acgrip._parse_task_view(TASK_CAN_APPLY_HTML, task_id=1)
    assert ca["state"] == "can_apply"
    assert ca["apply_href"] == "home.php?mod=task&do=apply&id=1"

    dr = acgrip._parse_task_view(TASK_CAN_DRAW_HTML, task_id=1)
    assert dr["state"] == "can_draw"
    assert dr["draw_href"] == "home.php?mod=task&do=draw&id=1"


class _FakeCookies:
    def __init__(self) -> None:
        self._data: dict[str, str] = {}

    def set(self, name: str, value: str, **_kwargs: Any) -> None:
        self._data[name] = value

    def clear(self) -> None:
        self._data.clear()

    def items(self):
        return self._data.items()


class _FakeSessionStore:
    def __init__(self, initial: dict[str, str] | None = None) -> None:
        self.cookies = dict(initial or {})
        self.saved_domain = ""

    def load_cookies_dict(self, domain_filter: str | None = None) -> dict[str, str]:
        return dict(self.cookies)

    def save_cookies_dict(self, cookies: dict[str, str], *, domain: str) -> None:
        self.cookies = dict(cookies)
        self.saved_domain = domain


class _FakeLogger:
    def __init__(self) -> None:
        self.lines: list[str] = []

    def info(self, msg: str) -> None:
        self.lines.append(f"INFO:{msg}")

    def warn(self, msg: str) -> None:
        self.lines.append(f"WARN:{msg}")

    warning = warn


def _make_ctx(
    *,
    fake_curl: Any,
    config: dict[str, Any] | None = None,
    secrets: dict[str, str] | None = None,
    initial_cookies: dict[str, str] | None = None,
) -> tuple[Any, _FakeSessionStore, _FakeLogger]:
    store = _FakeSessionStore(initial_cookies)
    log = _FakeLogger()
    ctx = SimpleNamespace(
        config=config or {"base_url": "https://bbs.acgrip.com", "enable_signin": True, "enable_redpacket": True, "task_id": 1},
        secrets=secrets if secrets is not None else {"username": "Carnivore", "password": "secret-password"},
        session=store,
        log=log,
        curl_session=lambda impersonate="chrome124": fake_curl,
    )
    return ctx, store, log


def test_run_relogins_with_pwmd5_signs_in_and_claims_two_step_redpacket() -> None:
    state = {"logged_in": False, "signed": False, "task_stage": "can_apply"}
    posted_login: dict[str, str] = {}
    posted_sign: dict[str, str] = {}

    class FakeCurl:
        def __init__(self) -> None:
            self.cookies = _FakeCookies()

        def close(self) -> None:
            pass

        def get(self, url: str, **_kwargs: Any) -> Any:
            if "mod=logging&action=login" in url:
                return SimpleNamespace(status_code=200, url=url, text=LOGIN_PAGE_HTML)
            if "dsu_paulsign" in url:
                if not state["logged_in"]:
                    return SimpleNamespace(status_code=200, url=url, text=ANON_SIGN_HTML)
                return SimpleNamespace(status_code=200, url=url, text=SIGNED_PAGE_HTML if state["signed"] else UNSIGNED_PAGE_HTML)
            if "mod=task&do=apply&id=1" in url:
                state["task_stage"] = "can_draw"
                return SimpleNamespace(status_code=200, url=url, text="<html><body>任务申请成功</body></html>")
            if "mod=task&do=draw&id=1" in url:
                state["task_stage"] = "cooldown"
                return SimpleNamespace(status_code=200, url=url, text="<html><body>恭喜您，任务已成功完成，您将收到站短通知！</body></html>")
            if "mod=task&do=view&id=1" in url:
                html_map = {
                    "can_apply": TASK_CAN_APPLY_HTML,
                    "can_draw": TASK_CAN_DRAW_HTML,
                    "cooldown": TASK_COOLDOWN_HTML,
                }
                return SimpleNamespace(status_code=200, url=url, text=html_map[state["task_stage"]])
            raise AssertionError(f"unexpected GET {url}")

        def post(self, url: str, data: dict[str, str], **_kwargs: Any) -> Any:
            if "loginsubmit=yes" in url:
                posted_login.update(data)
                assert data["password"] == acgrip._discuz_pwmd5("secret-password")
                assert data["cookietime"] == "2592000"
                assert data["loginfield"] == "username"
                state["logged_in"] = True
                self.cookies.set("3RQm_2132_auth", "fresh_auth_token")
                self.cookies.set("3RQm_2132_saltkey", "fresh_salt")
                return SimpleNamespace(status_code=200, url=url, text="<root><![CDATA[欢迎您回来，Carnivore]]></root>")
            if "operation=qiandao" in url:
                posted_sign.update(data)
                state["signed"] = True
                return SimpleNamespace(
                    status_code=200,
                    url=url,
                    text='<root><![CDATA[恭喜你签到成功!获得随机奖励 活跃度 27 .]]></root>',
                )
            raise AssertionError(f"unexpected POST {url}")

    ctx, store, _ = _make_ctx(fake_curl=FakeCurl(), initial_cookies={"3RQm_2132_auth": "expired_token"})
    res = acgrip.run(ctx)
    assert res.status == "ok"
    assert "每日签到成功" in res.summary
    assert "活跃度 27" in res.summary
    assert "累计 111 天" in res.summary
    assert "红包已领取" in res.summary
    assert "活跃度 8888" in res.summary
    assert store.cookies.get("3RQm_2132_auth") == "fresh_auth_token"
    assert store.saved_domain == ".acgrip.com"
    assert posted_sign["formhash"] == "9c632a4d"
    assert posted_sign["qdmode"] == "3"


def test_run_stops_with_cooldown_on_wrong_password() -> None:
    class FakeCurl:
        def __init__(self) -> None:
            self.cookies = _FakeCookies()

        def close(self) -> None:
            pass

        def get(self, url: str, **_kwargs: Any) -> Any:
            if "mod=logging&action=login" in url:
                return SimpleNamespace(status_code=200, url=url, text=LOGIN_PAGE_HTML)
            return SimpleNamespace(status_code=200, url=url, text=ANON_SIGN_HTML)

        def post(self, url: str, data: dict[str, str], **_kwargs: Any) -> Any:
            return SimpleNamespace(
                status_code=200,
                url=url,
                text='<root><![CDATA[登录失败，您还可以尝试 4 次]]></root>',
            )

    ctx, _, _ = _make_ctx(fake_curl=FakeCurl())
    res = acgrip.run(ctx)
    assert res.status == "need_action"
    assert res.cooldown is True
    assert "还可以尝试 4 次" in res.summary


def test_run_handles_already_signed_and_redpacket_cooldown() -> None:
    class FakeCurl:
        def __init__(self) -> None:
            self.cookies = _FakeCookies()

        def close(self) -> None:
            pass

        def get(self, url: str, **_kwargs: Any) -> Any:
            if "dsu_paulsign" in url:
                return SimpleNamespace(status_code=200, url=url, text=SIGNED_PAGE_HTML)
            if "mod=task&do=view&id=1" in url:
                return SimpleNamespace(status_code=200, url=url, text=TASK_COOLDOWN_HTML)
            raise AssertionError(f"unexpected GET {url}")

        def post(self, url: str, data: dict[str, str], **_kwargs: Any) -> Any:
            raise AssertionError(f"should not POST when already signed: {url}")

    ctx, _, _ = _make_ctx(fake_curl=FakeCurl(), initial_cookies={"3RQm_2132_auth": "valid"})
    res = acgrip.run(ctx)
    assert res.status == "ok"
    assert "今日已签到" in res.summary
    assert "红包冷却中（2027-1-28 00:00 后可领）" in res.summary


def test_run_falls_back_to_browser_on_cloudflare_403(monkeypatch: pytest.MonkeyPatch) -> None:
    class FakeCurl:
        def __init__(self) -> None:
            self.cookies = _FakeCookies()

        def close(self) -> None:
            pass

        def get(self, url: str, **_kwargs: Any) -> Any:
            return SimpleNamespace(
                status_code=403,
                url=url,
                text="<html><title>Just a moment...</title><body>cf-turnstile</body></html>",
            )

    called: dict[str, Any] = {}

    def fake_browser_run(ctx: Any, **kwargs: Any):
        called.update(kwargs)
        return acgrip.TaskResult.ok("每日签到成功；红包冷却中", slot_tag="Camoufox · 账密")

    monkeypatch.setattr(acgrip, "_run_via_browser", fake_browser_run)
    ctx, _, _ = _make_ctx(fake_curl=FakeCurl())
    res = acgrip.run(ctx)
    assert res.status == "ok"
    assert res.slot_tag == "Camoufox · 账密"
    assert called["username"] == "Carnivore"
    assert called["task_id"] == 1


def test_run_claims_one_step_gift_redpacket_directly() -> None:
    """标准 Discuz task_gift：do=apply 一步直接发放奖励并进入 30 天冷却。"""
    state = {"claimed": False}

    class FakeCurl:
        def __init__(self) -> None:
            self.cookies = _FakeCookies()

        def close(self) -> None:
            pass

        def get(self, url: str, **_kwargs: Any) -> Any:
            if "dsu_paulsign" in url:
                return SimpleNamespace(status_code=200, url=url, text=SIGNED_PAGE_HTML)
            if "mod=task&do=apply&id=1" in url:
                state["claimed"] = True
                return SimpleNamespace(
                    status_code=200,
                    url=url,
                    text="<html><body><div id='messagetext'>恭喜您，任务已成功完成，您将收到站短通知！</div></body></html>",
                )
            if "mod=task&do=view&id=1" in url:
                return SimpleNamespace(
                    status_code=200,
                    url=url,
                    text=TASK_COOLDOWN_HTML if state["claimed"] else TASK_CAN_APPLY_HTML,
                )
            raise AssertionError(f"unexpected GET {url}")

        def post(self, url: str, data: dict[str, str], **_kwargs: Any) -> Any:
            raise AssertionError(f"unexpected POST {url}")

    ctx, _, _ = _make_ctx(fake_curl=FakeCurl(), initial_cookies={"3RQm_2132_auth": "valid"})
    res = acgrip.run(ctx)
    assert res.status == "ok"
    assert "今日已签到" in res.summary
    assert "红包已领取（活跃度 8888，下次 2027-1-28 00:00）" in res.summary


def test_run_returns_partial_with_clean_error_when_redpacket_missing() -> None:
    missing_task_html = """
    <html><script>var discuz_uid = '45963';</script>
    <body><div id="nv">导航栏杂项</div><div id="messagetext"><p>抱歉，此任务不存在或已关闭</p></div></body></html>
    """

    class FakeCurl:
        def __init__(self) -> None:
            self.cookies = _FakeCookies()

        def close(self) -> None:
            pass

        def get(self, url: str, **_kwargs: Any) -> Any:
            if "dsu_paulsign" in url:
                return SimpleNamespace(status_code=200, url=url, text=SIGNED_PAGE_HTML)
            if "mod=task&do=view&id=1" in url:
                return SimpleNamespace(status_code=200, url=url, text=missing_task_html)
            raise AssertionError(f"unexpected GET {url}")

    ctx, _, _ = _make_ctx(fake_curl=FakeCurl(), initial_cookies={"3RQm_2132_auth": "valid"})
    res = acgrip.run(ctx)
    assert res.status == "partial"
    assert "今日已签到" in res.summary
    assert "抱歉，此任务不存在或已关闭" in res.summary
    assert "导航栏杂项" not in res.summary
