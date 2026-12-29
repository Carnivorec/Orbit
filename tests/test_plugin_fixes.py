"""插件批量修复回归测试：覆盖点115、115周年、不可躺 POST 签到、PTTime 魔力、U2 回执/UCoin、E-Hentai 大小写。"""

from __future__ import annotations

import importlib.util
import sys
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import httpx

ROOT = Path(__file__).resolve().parents[1]


def _load(rel_path: str, name: str):
    p = ROOT / rel_path
    parent = str(p.parent)
    if parent not in sys.path:
        sys.path.insert(0, parent)
    spec = importlib.util.spec_from_file_location(name, p)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


dian115 = _load("tasks/dian115/plugin.py", "dian115_under_test")
anniv = _load("tasks/115_anniversary/plugin.py", "anniv_115_under_test")
eh = _load("tasks/ehentai/plugin.py", "ehentai_under_test")
pt_parsers = _load("tasks/nexusphp_pt/parsers.py", "parsers")
pt_plugin = _load("tasks/nexusphp_pt/plugin.py", "nexusphp_pt_under_test")


def test_dian115_default_mode_is_lucky_and_receipt_formatting() -> None:
    schema = {f["key"]: f for f in dian115.META["config_schema"]}
    assert schema["signin_mode"]["default"] == "lucky"

    ok, msg = dian115._format_signin_receipt(
        {"award": 120, "lucky_tier": "jackpot", "streak": 5},
        mode_label="运气签到",
        pts_after="当前 1,556 积分",
    )
    assert ok is True
    assert "大奖" in msg and "+120 积分" in msg and "1,556" in msg

    ok2, msg2 = dian115._format_signin_receipt(
        {"award": -10, "lucky_tier": "penalty"},
        mode_label="运气签到",
        pts_after="当前 1,426 积分",
    )
    assert ok2 is True
    assert "倒霉" in msg2 and "-10 积分" in msg2

    ok3, msg3 = dian115._format_signin_receipt(
        {"message": "今日已签到"},
        mode_label="运气签到",
        pts_after="当前 1,436 积分",
    )
    assert ok3 is True and "今日已签到" in msg3


def test_115_anniv_retries_ssl_eof_and_reports_partial_on_second_failure(monkeypatch) -> None:
    calls = {"nav": 0, "closed": 0}
    logs: list[str] = []

    class FakeHttp:
        def get(self, url: str, params: Any = None, headers: Any = None) -> Any:
            if "my.115.com" in url:
                calls["nav"] += 1
                if calls["nav"] == 1:
                    raise httpx.ConnectError("[SSL: UNEXPECTED_EOF_WHILE_READING]")
                return SimpleNamespace(status_code=200, json=lambda: {"state": True, "data": {"user_id": 1, "user_name": "u"}})
            if "current" in url:
                return SimpleNamespace(
                    status_code=200,
                    json=lambda: {"state": True, "data": {"enabled": True, "server_time": 100, "current": {"id": 515 if params["act_id"] == "1" else 511, "end_time": 9999}}},
                )
            return SimpleNamespace(
                status_code=200,
                json=lambda: {"state": True, "data": {"joined": False, "qualification": {"qualified": True, "completed_daily_joins": 3, "required_daily_joins": 3}}},
            )

    class FakeBrowserHandle:
        context = object()

        def __enter__(self):
            return self

        def __exit__(self, *_):
            pass

        def save_state(self):
            pass

    class FakeLogger:
        def info(self, m: str) -> None:
            logs.append(m)

        def warn(self, m: str) -> None:
            logs.append(m)

        warning = warn

    ctx = SimpleNamespace(
        config={"max_captcha_attempts": 3},
        http=FakeHttp(),
        log=FakeLogger(),
        close=lambda: calls.__setitem__("closed", calls["closed"] + 1),
        browser=lambda engine="chromium": FakeBrowserHandle(),
    )

    monkeypatch.setattr(anniv.time, "sleep", lambda _s: None)
    submit_count = {"n": 0}

    def fake_submit(_br, _ctx, act_id, _pid, _max, *, deadline):
        submit_count["n"] += 1
        if act_id == anniv.ACT_DAILY:
            return {"ok": True}
        raise TimeoutError("临近单次任务时间预算上限")

    monkeypatch.setattr(anniv, "_submit", fake_submit)

    res = anniv.run(ctx)
    assert calls["nav"] == 2
    assert calls["closed"] == 1
    assert res.status == "partial"
    assert "好运天天见(id=515)报名成功" in res.summary
    assert "老乡星期五未完成" in res.summary


def test_tangpt_post_attendance_form_and_pttime_balance_parse() -> None:
    tang_html = """
    <html><body>
    魔力值 [ 使用 ]: 90,171,000.0
    <form method="post" action="attendance.php" style="display: inline-block;">
      <input type="submit" value="立即签到" class="btn" />
    </form>
    </body></html>
    """
    form = pt_parsers.parse_attendance_post_form("https://www.tangpt.top", tang_html)
    assert form is not None
    assert form[0] == "https://www.tangpt.top/attendance.php"

    pttime_html = """
    <html><body>
    魔力值(0魔力/小时) [ 使用&说明 ]：140531.8
    <div>这是您的第 10 次签到，已连续签到 10 天，本次签到获得 200 魔力值。</div>
    </body></html>
    """
    summary = pt_parsers.parse_magic_and_streak(pttime_html)
    assert "连续 10 天" in summary
    assert "+200 魔力" in summary
    assert "当前魔力 140531.8" in summary
    assert "当前魔力 200" not in summary


def test_tangpt_http_attendance_submits_post_form() -> None:
    posted: list[str] = []

    class FakeHttp:
        def get(self, url: str, **_kwargs: Any) -> Any:
            if "index.php" in url:
                return SimpleNamespace(status_code=200, url=url, text='<a href="logout.php">退出</a><a href="attendance.php">签到</a>')
            return SimpleNamespace(
                status_code=200,
                url=url,
                text='<a href="logout.php">退出</a><form method="post" action="attendance.php"><input type="submit" value="立即签到"></form>',
            )

        def post(self, url: str, **_kwargs: Any) -> Any:
            posted.append(url)
            return SimpleNamespace(
                status_code=200,
                url=url,
                text="<html><body>魔力值 [ 使用 ]: 90,171,100.0 <div>签到成功，连续签到 1 天，本次签到获得 100 魔力</div></body></html>",
            )

    class FakeLog:
        def info(self, _m: str) -> None:
            pass

        def warning(self, _m: str) -> None:
            pass

    ctx = SimpleNamespace(http=FakeHttp(), log=FakeLog())
    res, hit_cf = pt_plugin._try_http_attendance(ctx, "https://www.tangpt.top", {"c": "1"}, slot_tag="纯 HTTP")
    assert hit_cf is False
    assert posted == ["https://www.tangpt.top/attendance.php"]
    assert res is not None and res.status == "ok"
    assert "+100 魔力" in res.summary
    assert "90,171,100.0" in res.summary


def test_u2_result_ignores_global_log_and_parses_gold_silver_copper() -> None:
    check_html = """
    <html><body>
    [ 已签到 ] 分享率: 19,448.468
    <a href="ucoin.php">UCoin</a>:
    <span class="ucoin-notation ucoin-collapsed" title="<0.0001 逸">
      <span class="ucoin-symbol ucoin-gold">30</span>
      <span class="ucoin-symbol ucoin-silver">42</span>
      <span class="ucoin-symbol ucoin-copper">60</span>
    </span>
    <div>感谢，今天已签到。</div>
    <div>近一个月签到统计</div>
    <div>签到记录 #7144995 other_user (回答正确！) 奖励UCoin: 39</div>
    </body></html>
    """
    wrong_post_html = """
    <html><body>
    <div>回答错误：正确答案是某部动画，获得基础奖励。</div>
    <div>签到记录 #7144995 other_user (回答正确！)</div>
    </body></html>
    """
    summary = pt_parsers.parse_u2_showup_result(check_html, already=False, post_html=wrong_post_html)
    assert "回答错误" in summary
    assert "回答正确" not in summary
    assert "UCoin 30金42银60铜" in summary
    assert "分享率 19,448.468" in summary


def test_ehentai_case_insensitive_dawn_and_strict_login() -> None:
    real_html = """
    <html><body>
    <div>It is the dawn of a new day! Reflecting on your journey so far, you find that you are a little wiser.</div>
    <div>You gain 31 EXP, 232 Credits and 1 Hath!</div>
    <a href="/home.php">My Home</a>
    </body></html>
    """
    st, msg = eh.parse_news_html(real_html)
    assert st == "rewarded"
    assert "31 EXP, 232 Credits and 1 Hath!" in msg

    st_ban, _ = eh.parse_news_html("<html><body>Your IP address has been temporarily banned.</body></html>")
    assert st_ban == "failed"

    st_exp, _ = eh.parse_news_html("<html><body>Please Log In to continue.</body></html>")
    assert st_exp == "expired"


def test_mteam_profile_status_freshness_check() -> None:
    from datetime import datetime, timedelta, timezone

    cst = timezone(timedelta(hours=8))
    started = datetime(2026, 12, 29, 15, 55, 0, tzinfo=cst)

    fresh_payload = {
        "code": "0",
        "data": {
            "memberStatus": {
                "lastLogin": "2026-12-29 15:55:22",
                "lastBrowse": "2026-12-29 15:55:28",
            }
        },
    }
    res = pt_plugin._parse_mteam_profile_status(fresh_payload, started_at=started)
    assert res["login_fresh"] is True
    assert res["browse_fresh"] is True
    assert res["last_login"] == "2026-12-29 15:55:22"

    stale_payload = {
        "code": "0",
        "data": {
            "memberStatus": {
                "lastLogin": "2026-12-26 16:07:03",
                "lastBrowse": "2026-12-28 19:29:12",
            }
        },
    }
    res_stale = pt_plugin._parse_mteam_profile_status(stale_payload, started_at=started)
    assert res_stale["login_fresh"] is False
    assert res_stale["browse_fresh"] is False
