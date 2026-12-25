"""百度贴吧签到插件回归测试：覆盖假成功(error_code=0 + 嵌套 errno)、分页列表、批量签与重试逻辑。"""

from __future__ import annotations

import importlib.util
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

PLUGIN_PATH = Path(__file__).resolve().parents[1] / "tasks" / "tieba" / "plugin.py"
_SPEC = importlib.util.spec_from_file_location("tieba_plugin_under_test", PLUGIN_PATH)
assert _SPEC and _SPEC.loader
tieba = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(tieba)


def test_parse_single_sign_rejects_nested_320022_under_error_code_0() -> None:
    """历史缺陷回归：外层 error_code=0 但嵌套 error.errno=320022 绝不能判定为签到成功。"""
    resp = {
        "error": {"errno": "320022", "errmsg": "", "usermsg": "TBS校验失败"},
        "error_code": "0",
    }
    st, code, msg = tieba._parse_single_sign_response(resp)
    assert st == "tbs_invalid"
    assert code == "320022"
    assert "TBS" in msg


def test_parse_single_sign_requires_user_info_is_sign_in() -> None:
    ok_resp = {"error_code": "0", "user_info": {"is_sign_in": "1", "sign_bonus_point": "8"}}
    assert tieba._parse_single_sign_response(ok_resp) == ("signed", "0", "")

    empty_ok = {"error_code": "0"}
    st, _, _ = tieba._parse_single_sign_response(empty_ok)
    assert st == "failed"

    already_resp = {"error_code": "160002", "error_msg": "亲，你之前已经签过了"}
    assert tieba._parse_single_sign_response(already_resp)[0] == "already"

    rl_resp = {"error_code": "340011", "error_msg": "你签得太快了"}
    assert tieba._parse_single_sign_response(rl_resp)[0] == "rate_limit"


def test_parse_msign_detects_nested_rate_limit_and_counts_only_signed() -> None:
    rl_resp = {
        "error_code": "0",
        "error": {"errno": "340011", "usermsg": "你签得太快了"},
        "info": [],
    }
    ids, code, _ = tieba._parse_msign_response(rl_resp)
    assert ids == set()
    assert code == "340011"

    mixed_resp = {
        "error_code": "0",
        "info": [
            {"forum_id": "101", "signed": "1", "error": {"err_no": "0"}},
            {"forum_id": "102", "signed": "0", "error": {"err_no": "340006"}},
            {"forum_id": "103", "signed": "1", "error": {"err_no": "340011"}},
        ],
    }
    ids, code, _ = tieba._parse_msign_response(mixed_resp)
    assert ids == {"101"}
    assert code == "0"


def test_run_end_to_end_with_msign_and_retry(monkeypatch: pytest.MonkeyPatch) -> None:
    logs: list[str] = []

    class FakeLogger:
        def info(self, msg: str) -> None:
            logs.append(f"INFO:{msg}")

        def warn(self, msg: str) -> None:
            logs.append(f"WARN:{msg}")

    class FakeResp:
        def __init__(self, payload: dict[str, Any]) -> None:
            self._payload = payload

        def raise_for_status(self) -> None:
            return None

        def json(self) -> dict[str, Any]:
            return self._payload

    sign_attempts: dict[str, int] = {}

    class FakeClient:
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            pass

        def close(self) -> None:
            pass

        def post(self, url: str, data: dict[str, str], headers: dict[str, str]) -> FakeResp:
            if url == tieba.URL_LOGIN:
                return FakeResp({"error_code": "0", "user": {"id": "999"}, "anti": {"tbs": "valid_tbs"}})
            if url == tieba.URL_GETFORUMLIST:
                return FakeResp(
                    {
                        "error_code": "0",
                        "forum_info": [
                            {"forum_id": "1", "forum_name": "bar1", "is_sign_in": "1", "user_level": "12"},
                            {"forum_id": "2", "forum_name": "bar2", "is_sign_in": "0", "user_level": "11"},
                            {"forum_id": "3", "forum_name": "bar3", "is_sign_in": "0", "user_level": "10"},
                            {"forum_id": "4", "forum_name": "bar4", "is_sign_in": "0", "user_level": "9"},
                            {"forum_id": "5", "forum_name": "bar5", "is_sign_in": "0", "user_level": "8"},
                            {"forum_id": "6", "forum_name": "bar6", "is_sign_in": "0", "user_level": "5"},
                        ],
                    }
                )
            if url == tieba.URL_FORUM_LIKE:
                return FakeResp(
                    {
                        "error_code": "0",
                        "has_more": "0",
                        "forum_list": {
                            "non-gconforum": [
                                {"id": "7", "name": "banned_bar", "is_forbidden": "1", "level_id": "2"},
                                {"id": "8", "name": "extra_bar", "is_forbidden": "0", "level_id": "3"},
                            ]
                        },
                    }
                )
            if url == tieba.URL_MSIGN:
                return FakeResp(
                    {
                        "error_code": "0",
                        "info": [
                            {"forum_id": "2", "signed": "1", "error": {"err_no": "0"}},
                            {"forum_id": "3", "signed": "1", "error": {"err_no": "0"}},
                        ],
                    }
                )
            if url == tieba.URL_SIGN:
                kw = data["kw"]
                sign_attempts[kw] = sign_attempts.get(kw, 0) + 1
                # bar4 首次触发 340011 限流，重试后成功
                if kw == "bar4" and sign_attempts[kw] == 1:
                    return FakeResp({"error_code": "340011", "error_msg": "你签得太快了"})
                return FakeResp({"error_code": "0", "user_info": {"is_sign_in": "1"}})
            raise AssertionError(f"unexpected url: {url}")

    monkeypatch.setattr(tieba.httpx, "Client", FakeClient)
    monkeypatch.setattr(tieba.time, "sleep", lambda _: None)

    ctx = SimpleNamespace(
        secrets={"cookie": "BDUSS=fake_bduss_token; STOKEN=fake_stoken"},
        proxy_url=None,
        http=FakeClient(),
        log=FakeLogger(),
    )
    res = tieba.run(ctx)
    assert res.status == "ok"
    assert "新签 6、已签 1、失败 0（共 7 个有效吧）" in res.summary
    assert sign_attempts["bar4"] == 2
    assert any("忽略封禁吧 1" in line for line in logs)
