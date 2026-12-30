"""Orbit 后端核心、插件沙箱与 FastAPI API 集成测试。"""

from __future__ import annotations

import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from orbit.api import create_app
from orbit.config import OrbitConfig
from orbit.db import OrbitDB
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


def test_job_retry_migration_preserves_existing_job(tmp_path: Path) -> None:
    cfg = _make_config(tmp_path)
    vault = SecretVault(cfg.secret_key_path)
    db = OrbitDB(cfg.db_path, vault)
    job = db.create_job(name="旧任务", plugin_id="demo", cron="0 8 * * *", secrets_map={"cookie": "a=b"})
    with db.tx() as con:
        con.execute("ALTER TABLE jobs DROP COLUMN max_retries")
        con.execute("ALTER TABLE jobs DROP COLUMN consecutive_failures")

    migrated = OrbitDB(cfg.db_path, vault)
    assert migrated.get_job(job["id"]) == job
    assert migrated.get_job_secrets(job["id"]) == {"cookie": "a=b"}
    assert (job["max_retries"], job["consecutive_failures"]) == (5, 0)


def test_job_retry_limit_and_recovery(tmp_path: Path) -> None:
    cfg = _make_config(tmp_path)
    (cfg.tasks_dir / "offline.py").write_text(
        'from orbit_sdk import TaskResult\n'
        'META = {"id": "offline", "name": "离线任务", "default_engine": "http"}\n'
        'def run(ctx): return TaskResult.failed("离线失败")\n',
        encoding="utf-8",
    )
    app = create_app(cfg)
    with TestClient(app) as client:
        code, _ = app.state.auth.issue_one_time_token("login_code", ttl_sec=300)
        client.post("/api/auth/recovery/login", json={"code": code}).raise_for_status()
        draft = {"name": "离线实例", "plugin_id": "offline", "cron": "0 8 29 2 *"}
        assert client.post("/api/jobs", json={**draft, "max_retries": 0}).status_code == 422
        job = client.post("/api/jobs", json={**draft, "max_retries": 2}).raise_for_status().json()
        url = f"/api/jobs/{job['id']}"
        assert client.patch(url, json={"max_retries": 100}).status_code == 422

        for count in (1, 2):
            client.post(f"{url}/run").raise_for_status()
            for _ in range(60):
                job = client.get("/api/jobs").json()[0]
                if job["status"] != "running":
                    break
                time.sleep(0.1)
            assert job["status"] == "failed"
            assert (job["consecutive_failures"], job["max_retries"]) == (count, 2)
            scheduled = app.state.engine.scheduler.get_job(f"job:{job['id']}")
            if count == 1:
                assert job["cooldown_reason"] is None and scheduled is not None
        assert scheduled is None
        assert job["cooldown_reason"] == "连续失败已达上限（2/2 次），已暂停调度：离线失败"
        assert job["next_run_at"] == "已暂停（达到失败上限）"
        assert client.post(f"{url}/run").status_code == 409
        assert len(client.get(f"{url}/runs").json()) == 2
        restored = client.patch(url, json={"reset_failures": True}).json()
        assert restored["consecutive_failures"] == 0 and restored["cooldown_reason"] is None
        assert restored["status"] == "idle"
        assert app.state.engine.scheduler.get_job(f"job:{job['id']}") is not None


def test_retry_counter_transitions(tmp_path: Path) -> None:
    app = create_app(_make_config(tmp_path))
    db = app.state.db
    jid = db.create_job(name="离线任务", plugin_id="demo", cron="0 8 * * *", max_retries=2)["id"]

    def finish(status: str, reason: str | None = None):
        db.finish_run(
            run_id=db.create_run(job_id=jid), job_id=jid, status=status,
            duration_sec=1, summary="测试", logs=[], cooldown_reason=reason,
        )
        return db.get_job(jid)

    for success in ("ok", "partial"):
        assert finish("failed")["consecutive_failures"] == 1
        assert finish(success)["consecutive_failures"] == 0
    assert finish("need_action", "请扫码")["cooldown_reason"] == "请扫码"
    assert db.update_job(jid, {"max_retries": 3, "secrets": {}})["cooldown_reason"] == "请扫码"
    db.update_job(jid, {"reset_failures": True, "max_retries": 1})

    for patch in ({"enabled": True}, {"secrets": {"password": "new"}}, None, {"max_retries": 2}):
        paused = finish("timeout")
        assert paused["status"] == "timeout" and paused["cooldown_reason"]
        if patch == {"enabled": True}:
            db.update_job(jid, {"enabled": False})
        restored = db.update_job(jid, patch) if patch else app.state.engine.rescue_cookie(jid, "SID=abc")
        assert restored["consecutive_failures"] == 0 and restored["cooldown_reason"] is None
        assert restored["status"] == ("idle" if patch else "ok")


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
