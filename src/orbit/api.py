"""Orbit FastAPI HTTP API 与 SSE 实时推送层（严格遵循 docs/api-contract.md）。"""

from __future__ import annotations

import asyncio
import json
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from apscheduler.triggers.cron import CronTrigger
from fastapi import Depends, FastAPI, HTTPException, Query, Request, Response
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from . import __version__
from .config import OrbitConfig, load_config
from .db import RETRY_LIMIT_PREFIX, OrbitDB, now_str
from .notify import NotificationService
from .plugins import PluginRegistry, PluginValidationError
from .runner import OrbitEngine
from .security import SESSION_COOKIE_NAME, SESSION_TTL_SEC, AuthService, SecurityError
from .vault import SecretVault

# ---------- Pydantic 请求模型 ----------

class PasskeyLoginVerifyReq(BaseModel):
    challenge_id: str
    credential: dict[str, Any]


class RecoveryLoginReq(BaseModel):
    code: str


class PasskeyRegisterOptionsReq(BaseModel):
    token: str | None = None
    label: str = "通行密钥"


class PasskeyRegisterVerifyReq(BaseModel):
    challenge_id: str
    label: str = "通行密钥"
    credential: dict[str, Any]
    token: str | None = None


class JobCreateReq(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    plugin_id: str
    cron: str = "0 8 * * *"
    random_delay_sec: int = 300
    max_retries: int = Field(default=5, ge=1, le=99)
    proxy_id: str = "direct"
    notify_policy: str = "on_fail"
    enabled: bool = True
    config: dict[str, Any] = Field(default_factory=dict)
    secrets: dict[str, str] = Field(default_factory=dict)


class JobUpdateReq(BaseModel):
    name: str | None = None
    cron: str | None = None
    random_delay_sec: int | None = None
    max_retries: int | None = Field(default=None, ge=1, le=99)
    reset_failures: bool | None = None
    proxy_id: str | None = None
    notify_policy: str | None = None
    enabled: bool | None = None
    config: dict[str, Any] | None = None
    secrets: dict[str, str | None] | None = None


class QrStartReq(BaseModel):
    app: str = "tv"


class Code2FAReq(BaseModel):
    code: str


class CookieImportReq(BaseModel):
    cookie: str
    domain: str | None = None


class PluginCreateReq(BaseModel):
    id: str
    name: str
    default_engine: str = "http"
    default_cron: str = "0 8 * * *"
    description: str = ""


class PluginFileSaveReq(BaseModel):
    content: str


class PluginNewFileReq(BaseModel):
    filename: str
    content: str = ""


class ProxyCreateReq(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    url: str = Field(min_length=1, max_length=500)
    is_default: bool = False


class ProxyUpdateReq(BaseModel):
    name: str | None = None
    url: str | None = None
    is_default: bool | None = None


class NotifyTestReq(BaseModel):
    channel: str = "telegram"


def _client_ip(request: Request, trusted: list[str]) -> str:
    peer = request.client.host if request.client else ""
    if peer in trusted:
        cf_ip = request.headers.get("cf-connecting-ip")
        if cf_ip:
            return cf_ip.strip()
        xff = request.headers.get("x-forwarded-for")
        if xff:
            return xff.split(",")[0].strip()
    return peer


def _set_session_cookie(resp: Response, token: str, *, secure: bool) -> None:
    resp.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=token,
        max_age=SESSION_TTL_SEC,
        httponly=True,
        secure=secure,
        samesite="lax",
        path="/",
    )


def create_app(config: OrbitConfig | None = None) -> FastAPI:
    cfg = config or load_config()
    vault = SecretVault(cfg.secret_key_path)
    db = OrbitDB(cfg.db_path, vault)
    auth = AuthService(db, cfg)
    plugins = PluginRegistry(cfg.tasks_dir)
    notifier = NotificationService(db, console_origin=cfg.console_origin)
    engine = OrbitEngine(config=cfg, db=db, plugins=plugins, notifier=notifier)

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        engine.start()
        try:
            yield
        finally:
            engine.stop()

    app = FastAPI(title="Orbit", version=__version__, docs_url=None, redoc_url=None, lifespan=lifespan)
    app.state.config = cfg
    app.state.db = db
    app.state.auth = auth
    app.state.plugins = plugins
    app.state.notifier = notifier
    app.state.engine = engine

    @app.exception_handler(SecurityError)
    async def _sec_err(_: Request, exc: SecurityError):
        return JSONResponse(status_code=exc.status_code, content={"detail": str(exc)})

    @app.exception_handler(PluginValidationError)
    async def _pl_err(_: Request, exc: PluginValidationError):
        return JSONResponse(status_code=422, content={"detail": str(exc), "line": exc.line})

    def require_auth(request: Request) -> str:
        tok = request.cookies.get(SESSION_COOKIE_NAME)
        if not auth.validate_session(tok):
            raise HTTPException(status_code=401, detail="未登录或会话已过期")
        return tok or ""

    def enrich_job(
        job: dict[str, Any],
        next_map: dict[str, str],
        retry_map: dict[str, str] | None = None,
    ) -> dict[str, Any]:
        pl = plugins.get(job["plugin_id"])
        next_run = next_map.get(job["id"], "等待下次调度")
        retry_at = (retry_map or {}).get(job["id"]) if job["enabled"] and not job.get("cooldown_reason") else None
        if not job["enabled"]:
            next_run = "已停用"
        elif reason := job.get("cooldown_reason"):
            next_run = "已暂停（达到失败上限）" if reason.startswith(RETRY_LIMIT_PREFIX) else "已暂停（需人工介入）"
        return {
            **job,
            "plugin_name": pl.name if pl else job["plugin_id"],
            "needs_browser": pl.needs_browser if pl else False,
            "engine": pl.default_engine if pl else "http",
            "interactive_auth": pl.interactive_auth if pl else ["cookie"],
            "next_run_at": next_run,
            "retry_at": retry_at,
        }

    # ---------- Health ----------
    @app.get("/api/health")
    async def health() -> dict[str, Any]:
        return {"ok": True, "version": __version__, "time": now_str()}

    # ---------- Auth (Public, neutral) ----------
    @app.get("/api/auth/status")
    async def auth_status(request: Request) -> dict[str, Any]:
        tok = request.cookies.get(SESSION_COOKIE_NAME)
        return {
            "authenticated": auth.validate_session(tok),
            "domain": cfg.domain,
            "has_passkeys": auth.has_passkeys(),
            "server_time": now_str(),
            "timezone": cfg.timezone,
        }

    @app.post("/api/auth/passkey/login/options")
    async def passkey_login_options() -> dict[str, Any]:
        return auth.login_options()

    @app.post("/api/auth/passkey/login/verify")
    async def passkey_login_verify(body: PasskeyLoginVerifyReq, request: Request, response: Response) -> dict[str, Any]:
        sess = auth.login_verify(
            challenge_id=body.challenge_id,
            credential=body.credential,
            ip=_client_ip(request, cfg.trusted_proxies),
            user_agent=request.headers.get("user-agent", ""),
        )
        _set_session_cookie(response, sess, secure=cfg.secure_cookie)
        return {"ok": True}

    @app.post("/api/auth/recovery/login")
    async def recovery_login(body: RecoveryLoginReq, request: Request, response: Response) -> dict[str, Any]:
        sess = auth.recovery_code_login(
            body.code,
            ip=_client_ip(request, cfg.trusted_proxies),
            user_agent=request.headers.get("user-agent", ""),
        )
        _set_session_cookie(response, sess, secure=cfg.secure_cookie)
        return {"ok": True}

    @app.get("/api/auth/register/validate")
    async def validate_register_token(token: str = Query("")) -> dict[str, Any]:
        ok, exp = auth.validate_token(token, "enroll")
        return {"valid": ok, "expires_at": exp}

    @app.post("/api/auth/passkey/register/options")
    async def passkey_register_options(body: PasskeyRegisterOptionsReq, request: Request) -> dict[str, Any]:
        return auth.registration_options(token=body.token, session_token=request.cookies.get(SESSION_COOKIE_NAME))

    @app.post("/api/auth/passkey/register/verify")
    async def passkey_register_verify(body: PasskeyRegisterVerifyReq, request: Request, response: Response) -> dict[str, Any]:
        sess = auth.registration_verify(
            challenge_id=body.challenge_id,
            credential=body.credential,
            label=body.label,
            token=body.token,
            session_token=request.cookies.get(SESSION_COOKIE_NAME),
            ip=_client_ip(request, cfg.trusted_proxies),
            user_agent=request.headers.get("user-agent", ""),
        )
        _set_session_cookie(response, sess, secure=cfg.secure_cookie)
        return {"ok": True}

    @app.post("/api/auth/logout")
    async def logout(request: Request, response: Response) -> dict[str, Any]:
        auth.revoke_session(request.cookies.get(SESSION_COOKIE_NAME))
        response.delete_cookie(SESSION_COOKIE_NAME, path="/")
        return {"ok": True}

    # ---------- Passkeys (Protected) ----------
    @app.get("/api/passkeys", dependencies=[Depends(require_auth)])
    async def list_passkeys() -> list[dict[str, Any]]:
        return auth.list_passkeys()

    @app.delete("/api/passkeys/{cred_id}", dependencies=[Depends(require_auth)])
    async def remove_passkey(cred_id: str) -> dict[str, Any]:
        auth.delete_passkey(cred_id)
        return {"ok": True}

    @app.post("/api/passkeys/cli-hint", dependencies=[Depends(require_auth)])
    async def passkey_cli_hint() -> dict[str, str]:
        return {
            "command": "docker exec -it orbit orbit admin passkey-link --ttl 600",
            "login_code_command": "docker exec -it orbit orbit admin login-code --ttl 600",
        }

    # ---------- Overview ----------
    @app.get("/api/overview", dependencies=[Depends(require_auth)])
    async def overview() -> dict[str, Any]:
        jobs = db.list_jobs()
        return {
            "domain": cfg.domain,
            "version": __version__,
            "timezone": cfg.timezone,
            "server_time": now_str(),
            "host_memory": engine.get_host_memory(),
            "browser_queue": engine.get_queue_snapshot(),
            "summary": {
                "total": len(jobs),
                "enabled": sum(1 for j in jobs if j["enabled"]),
                "ok": sum(1 for j in jobs if j["status"] == "ok"),
                "running": sum(1 for j in jobs if j["status"] == "running"),
                "need_action": sum(1 for j in jobs if j["status"] == "need_action"),
                "failed": sum(1 for j in jobs if j["status"] in ("failed", "timeout")),
                "disabled": sum(1 for j in jobs if not j["enabled"]),
            },
        }

    def validate_cron_expr(expr: str) -> str:
        cleaned = " ".join(expr.strip().split())
        try:
            CronTrigger.from_crontab(cleaned, timezone=cfg.timezone)
        except Exception as exc:
            raise HTTPException(status_code=422, detail=f"执行计划格式无效（需为 5 段标准 Cron）：{exc}") from exc
        return cleaned

    # ---------- Jobs ----------
    @app.get("/api/jobs", dependencies=[Depends(require_auth)])
    async def list_jobs() -> list[dict[str, Any]]:
        next_map = engine.get_next_run_map()
        retry_map = engine.get_retry_run_map()
        return [enrich_job(j, next_map, retry_map) for j in db.list_jobs()]

    @app.post("/api/jobs", dependencies=[Depends(require_auth)])
    async def create_job(body: JobCreateReq) -> dict[str, Any]:
        if not plugins.get(body.plugin_id):
            raise HTTPException(status_code=404, detail=f"插件不存在: {body.plugin_id}")
        cron_expr = validate_cron_expr(body.cron)
        created = db.create_job(
            name=body.name,
            plugin_id=body.plugin_id,
            cron=cron_expr,
            random_delay_sec=body.random_delay_sec,
            max_retries=body.max_retries,
            proxy_id=body.proxy_id,
            notify_policy=body.notify_policy,
            enabled=body.enabled,
            config=body.config,
            secrets_map=body.secrets,
        )
        engine.sync_schedules()
        engine.bus.publish("job_updated", {"job_id": created["id"]})
        return enrich_job(created, engine.get_next_run_map(), engine.get_retry_run_map())

    @app.patch("/api/jobs/{job_id}", dependencies=[Depends(require_auth)])
    async def update_job(job_id: str, body: JobUpdateReq) -> dict[str, Any]:
        patch = body.model_dump(exclude_unset=True)
        if "cron" in patch and patch["cron"] is not None:
            patch["cron"] = validate_cron_expr(str(patch["cron"]))
        updated = db.update_job(job_id, patch)
        if not updated:
            raise HTTPException(status_code=404, detail="任务实例不存在")
        engine.sync_schedules()
        engine.bus.publish("job_updated", {"job_id": job_id})
        return enrich_job(updated, engine.get_next_run_map(), engine.get_retry_run_map())

    @app.delete("/api/jobs/{job_id}", dependencies=[Depends(require_auth)])
    async def delete_job(job_id: str) -> dict[str, Any]:
        if not db.delete_job(job_id):
            raise HTTPException(status_code=404, detail="任务实例不存在")
        engine.sync_schedules()
        engine.bus.publish("job_updated", {"job_id": job_id, "deleted": True})
        return {"ok": True}

    @app.post("/api/jobs/{job_id}/run", dependencies=[Depends(require_auth)])
    async def run_job_now(job_id: str) -> dict[str, Any]:
        try:
            return engine.trigger_job(job_id, trigger="manual")
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc

    @app.get("/api/jobs/{job_id}/runs", dependencies=[Depends(require_auth)])
    async def list_job_runs(job_id: str, limit: int = Query(20, ge=1, le=100)) -> list[dict[str, Any]]:
        return db.list_runs(job_id, limit=limit)

    @app.get("/api/runs/{run_id}", dependencies=[Depends(require_auth)])
    async def get_run_detail(run_id: str) -> dict[str, Any]:
        run = db.get_run(run_id)
        if not run:
            raise HTTPException(status_code=404, detail="执行记录不存在")
        return run

    @app.get("/api/runs/{run_id}/screenshot", dependencies=[Depends(require_auth)])
    async def get_run_screenshot(run_id: str) -> FileResponse:
        run = db.get_run(run_id)
        if not run or not run.get("screenshot_path"):
            raise HTTPException(status_code=404, detail="该执行记录无现场截图")
        p = Path(run["screenshot_path"]).resolve()
        if not p.exists() or cfg.screenshots_dir.resolve() not in p.parents:
            raise HTTPException(status_code=404, detail="截图文件不存在")
        return FileResponse(str(p))

    # ---------- Rescue ----------
    @app.post("/api/jobs/{job_id}/rescue/qr/start", dependencies=[Depends(require_auth)])
    async def rescue_qr_start(job_id: str, body: QrStartReq) -> dict[str, Any]:
        try:
            return await engine.start_qr_rescue(job_id, app=body.app)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except Exception as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc

    @app.get("/api/jobs/{job_id}/rescue/qr/status", dependencies=[Depends(require_auth)])
    async def rescue_qr_status(job_id: str, session_id: str = Query(...)) -> dict[str, Any]:
        return await engine.poll_qr_rescue(job_id, session_id)

    @app.post("/api/jobs/{job_id}/rescue/2fa", dependencies=[Depends(require_auth)])
    async def rescue_2fa(job_id: str, body: Code2FAReq) -> dict[str, Any]:
        try:
            updated = engine.rescue_2fa_code(job_id, body.code)
            return enrich_job(updated, engine.get_next_run_map())
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/api/jobs/{job_id}/rescue/cookie", dependencies=[Depends(require_auth)])
    async def rescue_cookie(job_id: str, body: CookieImportReq) -> dict[str, Any]:
        try:
            updated = engine.rescue_cookie(job_id, body.cookie, domain=body.domain)
            return enrich_job(updated, engine.get_next_run_map())
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    # ---------- Plugins ----------
    @app.get("/api/plugins", dependencies=[Depends(require_auth)])
    async def list_plugins() -> list[dict[str, Any]]:
        plugins.reload()
        jobs = db.list_jobs()
        counts: dict[str, int] = {}
        for j in jobs:
            counts[j["plugin_id"]] = counts.get(j["plugin_id"], 0) + 1
        return [p.to_public(job_count=counts.get(p.id, 0)) for p in plugins.list()]

    @app.get("/api/plugins/{plugin_id}/files", dependencies=[Depends(require_auth)])
    async def get_plugin_files(plugin_id: str) -> dict[str, Any]:
        try:
            return {"files": plugins.read_files(plugin_id)}
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc

    @app.post("/api/plugins", dependencies=[Depends(require_auth)])
    async def create_plugin(body: PluginCreateReq) -> dict[str, Any]:
        cron_expr = validate_cron_expr(body.default_cron)
        rec = plugins.create_plugin(
            plugin_id=body.id,
            name=body.name,
            default_engine=body.default_engine,
            default_cron=cron_expr,
            description=body.description,
        )
        engine.bus.publish("plugin_reloaded", {"plugin_id": rec.id})
        return rec.to_public(job_count=0)

    @app.put("/api/plugins/{plugin_id}/files/{filename}", dependencies=[Depends(require_auth)])
    async def save_plugin_file(plugin_id: str, filename: str, body: PluginFileSaveReq) -> dict[str, Any]:
        try:
            rec = plugins.save_file_and_reload(plugin_id, filename, body.content)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        engine.sync_schedules()
        engine.bus.publish("plugin_reloaded", {"plugin_id": rec.id})
        return rec.to_public()

    @app.post("/api/plugins/{plugin_id}/files", dependencies=[Depends(require_auth)])
    async def create_plugin_file(plugin_id: str, body: PluginNewFileReq) -> dict[str, Any]:
        try:
            rec = plugins.save_file_and_reload(plugin_id, body.filename, body.content)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        engine.bus.publish("plugin_reloaded", {"plugin_id": rec.id})
        return rec.to_public()

    @app.post("/api/plugins/{plugin_id}/trial", dependencies=[Depends(require_auth)])
    async def trial_plugin(plugin_id: str) -> dict[str, Any]:
        try:
            return await asyncio.to_thread(plugins.trial_run, plugin_id)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc

    @app.delete("/api/plugins/{plugin_id}", dependencies=[Depends(require_auth)])
    async def delete_plugin(plugin_id: str) -> dict[str, Any]:
        if not plugins.delete_plugin(plugin_id):
            raise HTTPException(status_code=404, detail="插件不存在")
        engine.bus.publish("plugin_reloaded", {"plugin_id": plugin_id, "deleted": True})
        return {"ok": True}

    # ---------- Proxies ----------
    @app.get("/api/proxies", dependencies=[Depends(require_auth)])
    async def list_proxies() -> list[dict[str, Any]]:
        return db.list_proxies()

    @app.post("/api/proxies", dependencies=[Depends(require_auth)])
    async def create_proxy(body: ProxyCreateReq) -> dict[str, Any]:
        return db.create_proxy(name=body.name, url=body.url, is_default=body.is_default)

    @app.patch("/api/proxies/{proxy_id}", dependencies=[Depends(require_auth)])
    async def update_proxy(proxy_id: str, body: ProxyUpdateReq) -> dict[str, Any]:
        updated = db.update_proxy(proxy_id, name=body.name, url=body.url, is_default=body.is_default)
        if not updated:
            raise HTTPException(status_code=404, detail="代理不存在")
        return updated

    @app.delete("/api/proxies/{proxy_id}", dependencies=[Depends(require_auth)])
    async def delete_proxy(proxy_id: str) -> dict[str, Any]:
        if not db.delete_proxy(proxy_id):
            raise HTTPException(status_code=400, detail="内置直连不可删除或代理不存在")
        return {"ok": True}

    @app.post("/api/proxies/{proxy_id}/test", dependencies=[Depends(require_auth)])
    async def test_proxy(proxy_id: str) -> dict[str, Any]:
        try:
            return await engine.probe_proxy(proxy_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc

    # ---------- Notifications ----------
    @app.get("/api/notifications", dependencies=[Depends(require_auth)])
    async def get_notifications() -> dict[str, Any]:
        return db.get_notifications_public()

    @app.put("/api/notifications", dependencies=[Depends(require_auth)])
    async def save_notifications(payload: dict[str, Any]) -> dict[str, Any]:
        res = db.save_notifications(payload)
        engine.sync_schedules()
        return res

    @app.post("/api/notifications/test", dependencies=[Depends(require_auth)])
    async def test_notifications(body: NotifyTestReq) -> dict[str, Any]:
        ok, msg = await asyncio.to_thread(notifier.send_test, body.channel)
        return {"ok": ok, "message": msg}

    # ---------- SSE Real-time Events ----------
    @app.get("/api/events", dependencies=[Depends(require_auth)])
    async def sse_events(request: Request) -> StreamingResponse:
        async def _stream():
            yield f"event: queue_updated\ndata: {json.dumps(engine.get_queue_snapshot(), ensure_ascii=False)}\n\n"
            async for msg in engine.bus.subscribe():
                if await request.is_disconnected():
                    break
                yield f"event: {msg['event']}\ndata: {json.dumps(msg['data'], ensure_ascii=False)}\n\n"

        return StreamingResponse(
            _stream(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        )

    # ---------- Static SPA Frontend Hosting ----------
    if cfg.web_dir.exists() and (cfg.web_dir / "index.html").exists():
        assets_dir = cfg.web_dir / "assets"
        if assets_dir.exists():
            app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

        @app.get("/{full_path:path}")
        async def spa_fallback(full_path: str) -> FileResponse:
            if full_path.startswith("api/"):
                raise HTTPException(status_code=404, detail="API endpoint not found")
            candidate = (cfg.web_dir / full_path).resolve()
            if full_path and candidate.is_file() and cfg.web_dir.resolve() in candidate.parents:
                return FileResponse(str(candidate))
            return FileResponse(str(cfg.web_dir / "index.html"))

    return app
