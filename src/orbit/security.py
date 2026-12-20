"""Passkey (WebAuthn) 认证、会话管理、一次性注册链接与 CLI 登录码。"""

from __future__ import annotations

import hashlib
import json
import secrets
import threading
import time
from collections import defaultdict, deque
from typing import Any

from webauthn import (
    generate_authentication_options,
    generate_registration_options,
    options_to_json,
    verify_authentication_response,
    verify_registration_response,
)
from webauthn.helpers import (
    base64url_to_bytes,
    bytes_to_base64url,
    parse_authentication_credential_json,
    parse_registration_credential_json,
)
from webauthn.helpers.exceptions import WebAuthnException
from webauthn.helpers.structs import (
    AuthenticatorSelectionCriteria,
    PublicKeyCredentialDescriptor,
    ResidentKeyRequirement,
    UserVerificationRequirement,
)

from .config import OrbitConfig
from .db import OrbitDB, now_str

SESSION_COOKIE_NAME = "orbit_session"
SESSION_TTL_SEC = 14 * 86400
CHALLENGE_TTL_SEC = 300


class SecurityError(RuntimeError):
    def __init__(self, message: str, status_code: int = 400) -> None:
        super().__init__(message)
        self.status_code = status_code


def _sha256_hex(raw: str) -> str:
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


class RateLimiter:
    """按客户端真实 IP 滑动窗口限流。"""

    def __init__(self, max_hits: int = 20, window_sec: float = 60.0) -> None:
        self._max = max_hits
        self._window = window_sec
        self._lock = threading.Lock()
        self._hits: dict[str, deque[float]] = defaultdict(deque)

    def check(self, key: str) -> None:
        now = time.monotonic()
        with self._lock:
            q = self._hits[key]
            while q and now - q[0] > self._window:
                q.popleft()
            if len(q) >= self._max:
                raise SecurityError("请求过于频繁，请稍后再试", status_code=429)
            q.append(now)


class AuthService:
    def __init__(self, db: OrbitDB, config: OrbitConfig) -> None:
        self.db = db
        self.config = config
        self._lock = threading.Lock()
        self._challenges: dict[str, dict[str, Any]] = {}
        self.limiter = RateLimiter(max_hits=25, window_sec=60.0)

    def _user_handle(self) -> bytes:
        with self._lock:
            val = self.db.kv_get("security.webauthn_user_handle")
            if not val:
                val = secrets.token_hex(16)
                self.db.kv_set("security.webauthn_user_handle", val)
            return bytes.fromhex(str(val))

    def _issue_challenge(self, challenge: bytes, purpose: str, binding: str = "") -> str:
        cid = secrets.token_urlsafe(24)
        now = time.time()
        with self._lock:
            # 清理过期挑战
            expired = [k for k, v in self._challenges.items() if v["exp"] < now]
            for k in expired:
                self._challenges.pop(k, None)
            self._challenges[cid] = {
                "challenge": challenge,
                "purpose": purpose,
                "binding": binding,
                "exp": now + CHALLENGE_TTL_SEC,
            }
        return cid

    def _take_challenge(self, cid: str, purpose: str, binding: str = "") -> bytes:
        with self._lock:
            item = self._challenges.pop(cid, None)
        if not item or item["exp"] < time.time() or item["purpose"] != purpose or item["binding"] != binding:
            raise SecurityError("验证挑战已过期或无效，请重试", status_code=400)
        return item["challenge"]

    # ---------- Passkeys ----------
    def list_passkeys(self) -> list[dict[str, Any]]:
        with self.db.tx() as con:
            rows = con.execute(
                "SELECT credential_id, label, device, created_at, last_used_at FROM passkeys ORDER BY created_at ASC"
            ).fetchall()
        return [
            {
                "id": r["credential_id"],
                "label": r["label"],
                "device": r["device"],
                "created_at": r["created_at"],
                "last_used_at": r["last_used_at"] or "尚未使用",
            }
            for r in rows
        ]

    def has_passkeys(self) -> bool:
        return len(self.list_passkeys()) > 0

    def delete_passkey(self, credential_id: str) -> None:
        with self.db.tx() as con:
            cnt = con.execute("SELECT COUNT(*) FROM passkeys").fetchone()[0]
            if cnt <= 1:
                raise SecurityError("至少需保留 1 个通行密钥，防止控制台被锁死", status_code=400)
            cur = con.execute("DELETE FROM passkeys WHERE credential_id=?", (credential_id,))
            if cur.rowcount <= 0:
                raise SecurityError("未找到指定通行密钥", status_code=404)

    # ---------- One-time Tokens (CLI passkey-link & login-code) ----------
    def issue_one_time_token(self, purpose: str, *, ttl_sec: int = 600) -> tuple[str, str]:
        if purpose == "login_code":
            raw = "ORB-" + "-".join(secrets.token_hex(2).upper() for _ in range(3))
        else:
            raw = secrets.token_urlsafe(32)
        now = time.time()
        exp = now + ttl_sec
        with self.db.tx() as con:
            con.execute(
                "INSERT INTO auth_tokens (token_hash, purpose, created_at, expires_at, used) VALUES (?, ?, ?, ?, 0)",
                (_sha256_hex(raw), purpose, now, exp),
            )
        exp_str = time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(exp))
        return raw, exp_str

    def validate_token(self, token: str, purpose: str) -> tuple[bool, str]:
        if not token:
            return False, ""
        with self.db.tx() as con:
            r = con.execute(
                "SELECT expires_at, used FROM auth_tokens WHERE token_hash=? AND purpose=?",
                (_sha256_hex(token.strip()), purpose),
            ).fetchone()
        if not r or r["used"] or r["expires_at"] < time.time():
            return False, ""
        return True, time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(r["expires_at"]))

    def consume_token(self, token: str, purpose: str) -> bool:
        with self.db.tx() as con:
            cur = con.execute(
                "UPDATE auth_tokens SET used=1 WHERE token_hash=? AND purpose=? AND used=0 AND expires_at >= ?",
                (_sha256_hex(token.strip()), purpose, time.time()),
            )
            return cur.rowcount > 0

    # ---------- Sessions ----------
    def create_session(self, *, ip: str = "", user_agent: str = "") -> str:
        raw = secrets.token_urlsafe(32)
        now = time.time()
        with self.db.tx() as con:
            con.execute(
                "INSERT INTO sessions (token_hash, created_at, expires_at, ip, user_agent) VALUES (?, ?, ?, ?, ?)",
                (_sha256_hex(raw), now, now + SESSION_TTL_SEC, ip, user_agent[:200]),
            )
        return raw

    def validate_session(self, session_token: str | None) -> bool:
        if not session_token:
            return False
        with self.db.tx() as con:
            r = con.execute(
                "SELECT expires_at FROM sessions WHERE token_hash=?",
                (_sha256_hex(session_token),),
            ).fetchone()
        return bool(r and r["expires_at"] > time.time())

    def revoke_session(self, session_token: str | None) -> None:
        if not session_token:
            return
        with self.db.tx() as con:
            con.execute("DELETE FROM sessions WHERE token_hash=?", (_sha256_hex(session_token),))

    # ---------- WebAuthn Registration ----------
    def registration_options(self, *, token: str | None = None, session_token: str | None = None) -> dict[str, Any]:
        if token:
            ok, _ = self.validate_token(token, "enroll")
            if not ok:
                raise SecurityError("注册链接无效或已过期", status_code=400)
            binding = _sha256_hex(token.strip())
        elif self.validate_session(session_token):
            binding = _sha256_hex(session_token or "")
        else:
            raise SecurityError("需要有效注册链接或已登录会话", status_code=401)

        existing = self.list_passkeys()
        options = generate_registration_options(
            rp_id=self.config.domain,
            rp_name="Orbit",
            user_id=self._user_handle(),
            user_name="admin",
            user_display_name="Orbit Admin",
            timeout=300000,
            authenticator_selection=AuthenticatorSelectionCriteria(
                resident_key=ResidentKeyRequirement.REQUIRED,
                user_verification=UserVerificationRequirement.REQUIRED,
            ),
            exclude_credentials=[
                PublicKeyCredentialDescriptor(id=base64url_to_bytes(p["id"]))
                for p in existing
            ],
        )
        cid = self._issue_challenge(options.challenge, "register", binding)
        return {"challenge_id": cid, "options": json.loads(options_to_json(options))}

    def registration_verify(
        self,
        *,
        challenge_id: str,
        credential: dict[str, Any],
        label: str,
        token: str | None = None,
        session_token: str | None = None,
        ip: str = "",
        user_agent: str = "",
    ) -> str:
        binding = _sha256_hex(token.strip()) if token else _sha256_hex(session_token or "")
        challenge = self._take_challenge(challenge_id, "register", binding)

        try:
            parsed = parse_registration_credential_json(credential)
            client_data = json.loads(parsed.response.client_data_json)
            if not isinstance(client_data, dict) or client_data.get("crossOrigin", False) is not False:
                raise SecurityError("不允许跨站注册通行密钥", status_code=400)
            verified = verify_registration_response(
                credential=parsed,
                expected_challenge=challenge,
                expected_rp_id=self.config.domain,
                expected_origin=self.config.console_origin,
                require_user_verification=True,
            )
        except SecurityError:
            raise
        except (WebAuthnException, ValueError, TypeError, KeyError) as exc:
            raise SecurityError(f"通行密钥注册校验失败: {exc}", status_code=400) from exc

        if token and not self.consume_token(token, "enroll"):
            raise SecurityError("注册链接无效或已被使用", status_code=400)

        cred_id = bytes_to_base64url(verified.credential_id)
        transports = [t.value for t in (parsed.response.transports or [])]
        device = "Bitwarden / 浏览器认证器" if "internal" in transports or "hybrid" in transports else "硬件 / 跨端认证器"
        with self.db.tx() as con:
            con.execute(
                """INSERT INTO passkeys (credential_id, public_key, sign_count, transports, label, device, created_at, last_used_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    cred_id,
                    verified.credential_public_key,
                    verified.sign_count,
                    json.dumps(transports),
                    label.strip() or "通行密钥",
                    device,
                    now_str(),
                    now_str(),
                ),
            )
        self.db.audit("auth.passkey_register", ip=ip, ok=True, detail={"label": label})
        return self.create_session(ip=ip, user_agent=user_agent)

    # ---------- WebAuthn Login ----------
    def login_options(self) -> dict[str, Any]:
        existing = self.list_passkeys()
        if not existing:
            raise SecurityError("尚未绑定通行密钥，请先通过服务器 CLI 生成一次性注册链接", status_code=400)
        options = generate_authentication_options(
            rp_id=self.config.domain,
            timeout=180000,
            allow_credentials=[
                PublicKeyCredentialDescriptor(id=base64url_to_bytes(p["id"]))
                for p in existing
            ],
            user_verification=UserVerificationRequirement.REQUIRED,
        )
        cid = self._issue_challenge(options.challenge, "login")
        return {"challenge_id": cid, "options": json.loads(options_to_json(options))}

    def login_verify(
        self,
        *,
        challenge_id: str,
        credential: dict[str, Any],
        ip: str = "",
        user_agent: str = "",
    ) -> str:
        self.limiter.check(ip or "unknown")
        challenge = self._take_challenge(challenge_id, "login")

        try:
            parsed = parse_authentication_credential_json(credential)
            cred_id = bytes_to_base64url(parsed.raw_id)
        except (WebAuthnException, ValueError, TypeError, KeyError) as exc:
            raise SecurityError("通行密钥格式无效", status_code=400) from exc

        with self.db.tx() as con:
            row = con.execute("SELECT * FROM passkeys WHERE credential_id=?", (cred_id,)).fetchone()
        if not row:
            self.db.audit("auth.passkey_login", ip=ip, ok=False, detail={"reason": "unknown_cred"})
            raise SecurityError("未识别的通行密钥", status_code=401)

        try:
            verified = verify_authentication_response(
                credential=parsed,
                expected_challenge=challenge,
                expected_rp_id=self.config.domain,
                expected_origin=self.config.console_origin,
                credential_public_key=bytes(row["public_key"]),
                credential_current_sign_count=int(row["sign_count"]),
                require_user_verification=True,
            )
        except (WebAuthnException, ValueError, TypeError, KeyError) as exc:
            self.db.audit("auth.passkey_login", ip=ip, ok=False, detail={"reason": str(exc)})
            raise SecurityError("通行密钥签名校验失败", status_code=401) from exc

        with self.db.tx() as con:
            con.execute(
                "UPDATE passkeys SET sign_count=?, last_used_at=? WHERE credential_id=?",
                (verified.new_sign_count, now_str(), cred_id),
            )
        self.db.audit("auth.passkey_login", ip=ip, ok=True, detail={"label": row["label"]})
        return self.create_session(ip=ip, user_agent=user_agent)

    def recovery_code_login(self, code: str, *, ip: str = "", user_agent: str = "") -> str:
        self.limiter.check(ip or "unknown")
        if not self.consume_token(code, "login_code"):
            self.db.audit("auth.recovery_login", ip=ip, ok=False)
            raise SecurityError("一次性登录码无效或已过期", status_code=401)
        self.db.audit("auth.recovery_login", ip=ip, ok=True)
        return self.create_session(ip=ip, user_agent=user_agent)
