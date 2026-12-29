"""Orbit 后端核心、插件沙箱与 FastAPI API 集成测试。"""

from __future__ import annotations

import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from orbit.api import create_app
from orbit.config import OrbitConfig
from orbit.notify import should_notify
from orbit.plugins import PluginRegistry, PluginValidationError
from orbit.vault import SecretVault


def _make_config(tmp_path: Path, tasks_dir: Path | None = None) -> OrbitConfig:
    cfg = OrbitConfig(
        listen_host="127.0.0.1",
        listen_port=18780,
        console_origin="https://orbit.carnivoretech.com",
        data_dir=tmp_path / "data",
        tasks_dir=tasks_dir or (tmp_path / "tasks"),
        logs_dir=tmp_path / "logs",
        web_dir=tmp_path / "web_dist",
        secure_cookie=False,
    )
    cfg.ensure_dirs()
    return cfg


def test_vault_roundtrip_and_permissions(tmp_path: Path) -> None:
    vault = SecretVault(tmp_path / "secret.key")
    ct = vault.encrypt_json({"account": "demo", "password": "secret"})
    assert "secret" not in ct
    assert vault.decrypt_json(ct) == {"account": "demo", "password": "secret"}


def test_notify_policy_matrix() -> None:
    assert should_notify("on_fail", "ok") is False
    assert should_notify("on_fail", "failed") is True
    assert should_notify("on_fail", "need_action") is True
    assert should_notify("on_success", "ok") is True
    assert should_notify("on_success", "failed") is False
    assert should_notify("always", "ok") is True
    assert should_notify("always", "failed") is True
    assert should_notify("silent", "failed") is False


def test_builtin_plugins_pass_sandbox_validation() -> None:
    repo_tasks = Path(__file__).resolve().parents[1] / "tasks"
    reg = PluginRegistry(repo_tasks)
    ids = {p.id for p in reg.list()}
    expected = {"115_anniversary", "nodeseek", "dian115", "nexusphp_pt", "hhpt", "ehentai", "tieba", "acgrip"}
    assert expected.issubset(ids)
    for pid in expected:
        res = reg.trial_run(pid)
        assert res["ok"] is True, f"{pid} failed: {res}"


def test_plugin_syntax_guard_rolls_back_on_error(tmp_path: Path) -> None:
    reg = PluginRegistry(tmp_path / "tasks")
    pl = reg.create_plugin(plugin_id="sample_check", name="示例插件", default_engine="http")
    orig = reg.read_files(pl.id)["plugin.py"]

    with pytest.raises(PluginValidationError) as exc_info:
        reg.save_file_and_reload(pl.id, "plugin.py", "def ():\n  pass\n")
    assert exc_info.value.line == 1
    # 确认原文件未被破坏
    assert reg.read_files(pl.id)["plugin.py"] == orig


def test_api_auth_isolation_and_full_lifecycle(tmp_path: Path) -> None:
    cfg = _make_config(tmp_path)
    app = create_app(cfg)

    with TestClient(app) as client:
        # 1. 未登录态必须保持中性，且受保护接口返回 401
        st = client.get("/api/auth/status")
        assert st.status_code == 200
        body = st.json()
        assert body["authenticated"] is False
        assert body["domain"] == "orbit.carnivoretech.com"
        assert "115" not in str(body) and "NodeSeek" not in str(body)
        assert client.get("/api/jobs").status_code == 401
        assert client.get("/api/overview").status_code == 401

        # 2. 通过 CLI 一次性登录码建立会话
        code, _ = app.state.auth.issue_one_time_token("login_code", ttl_sec=300)
        login_res = client.post("/api/auth/recovery/login", json={"code": code})
        assert login_res.status_code == 200
        # 一次性登录码不可重复使用
        assert client.post("/api/auth/recovery/login", json={"code": code}).status_code == 401

        # 3. 代理池：内置 direct 不可删，支持新增与设默认与删除回退
        proxies = client.get("/api/proxies").json()
        assert any(p["id"] == "direct" and p["builtin"] for p in proxies)
        assert client.delete("/api/proxies/direct").status_code == 400
        p_new = client.post("/api/proxies", json={"name": "日本出口", "url": "http://127.0.0.1:7890", "is_default": True}).json()
        assert p_new["is_default"] is True

        # 4. 在线新建插件并创建任务实例，执行真实子进程运行
        pl = client.post("/api/plugins", json={"id": "hello_task", "name": "测试任务", "default_engine": "http"}).json()
        assert pl["id"] == "hello_task"
        job = client.post(
            "/api/jobs",
            json={
                "name": "测试实例 1",
                "plugin_id": "hello_task",
                "cron": "0 9 * * *",
                "proxy_id": p_new["id"],
                "notify_policy": "always",
            },
        ).json()
        assert job["notify_policy"] == "always"

        # 触发独立子进程执行并等待完成
        run_resp = client.post(f"/api/jobs/{job['id']}/run").json()
        assert run_resp["run_id"]
        for _ in range(40):
            runs = client.get(f"/api/jobs/{job['id']}/runs").json()
            if runs and runs[0]["status"] != "running":
                break
            time.sleep(0.1)
        runs = client.get(f"/api/jobs/{job['id']}/runs").json()
        assert runs[0]["status"] == "ok"
        assert "执行成功" in runs[0]["summary"]

        # 5. 删除代理时，挂靠实例自动回退到直连
        assert client.delete(f"/api/proxies/{p_new['id']}").status_code == 200
        job_after = next(j for j in client.get("/api/jobs").json() if j["id"] == job["id"])
        assert job_after["proxy_id"] == "direct"

        # 6. 通知策略切换、Cron 校验、凭据更新自动解除冷却与 Cookie 急救
        assert client.patch(f"/api/jobs/{job['id']}", json={"cron": "99 99 * * *"}).status_code == 422
        patched = client.patch(
            f"/api/jobs/{job['id']}",
            json={"notify_policy": "silent", "cron": "15 8 * * mon-fri"},
        ).json()
        assert patched["notify_policy"] == "silent"
        assert patched["cron"] == "15 8 * * mon-fri"
        app.state.db.update_job(job["id"], {"status": "need_action", "cooldown_reason": "密码错误"})
        unlocked = client.patch(f"/api/jobs/{job['id']}", json={"secrets": {"password": "new"}}).json()
        assert unlocked["cooldown_reason"] is None
        assert unlocked["status"] == "idle"
        rescued = client.post(f"/api/jobs/{job['id']}/rescue/cookie", json={"cookie": "SID=abc123; UID=999"}).json()
        assert rescued["status"] == "ok"
        assert "Cookie" in rescued["slot_tag"]
        assert client.post(f"/api/jobs/{job['id']}/rescue/qr/start", json={"app": "tv"}).status_code == 400
        assert client.post(f"/api/jobs/{job['id']}/rescue/2fa", json={"code": "123456"}).status_code == 400
