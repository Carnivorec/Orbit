"""本地对称加密保险箱（Fernet + 600 权限 secret.key）。"""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

from cryptography.fernet import Fernet, InvalidToken


class SecretVault:
    def __init__(self, key_path: Path) -> None:
        self.key_path = key_path
        self._fernet = Fernet(self._load_or_create_key())

    def _load_or_create_key(self) -> bytes:
        self.key_path.parent.mkdir(parents=True, exist_ok=True)
        if self.key_path.exists():
            raw = self.key_path.read_bytes().strip()
            if raw:
                return raw
        key = Fernet.generate_key()
        tmp = self.key_path.with_suffix(".tmp")
        tmp.write_bytes(key + b"\n")
        if os.name == "posix":
            os.chmod(tmp, 0o600)
        os.replace(tmp, self.key_path)
        if os.name == "posix":
            os.chmod(self.key_path, 0o600)
        return key

    def encrypt_str(self, plaintext: str) -> str:
        return self._fernet.encrypt(plaintext.encode("utf-8")).decode("ascii")

    def decrypt_str(self, ciphertext: str) -> str:
        if not ciphertext:
            return ""
        try:
            return self._fernet.decrypt(ciphertext.encode("ascii")).decode("utf-8")
        except InvalidToken as exc:
            raise ValueError("凭据解密失败：密钥不匹配或密文损坏") from exc

    def encrypt_json(self, obj: dict[str, Any]) -> str:
        return self.encrypt_str(json.dumps(obj, ensure_ascii=False))

    def decrypt_json(self, ciphertext: str) -> dict[str, Any]:
        if not ciphertext:
            return {}
        data = json.loads(self.decrypt_str(ciphertext))
        return data if isinstance(data, dict) else {}
