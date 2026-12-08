"""API 令牌的可选加密回显，不改变原有摘要认证。"""
from __future__ import annotations

import hashlib
import hmac
import os
import sqlite3
from pathlib import Path

from cryptography.fernet import Fernet, InvalidToken


class TokenRecoveryUnavailable(Exception):
    """密钥或密文不可用时禁止替换密钥和返回不可靠的明文。"""


class TokenRecoveryStore:
    def __init__(self, data_dir: Path) -> None:
        self.data_dir = data_dir
        self.key_path = data_dir / "api-token-recovery.key"

    @staticmethod
    def settings(connection: sqlite3.Connection) -> dict[str, object]:
        row = connection.execute("SELECT enabled,revision FROM api_token_recovery_settings WHERE id=1").fetchone()
        if row is None:
            raise TokenRecoveryUnavailable("token_recovery_settings_unavailable")
        return {"enabled": bool(row["enabled"]), "revision": int(row["revision"])}

    def _cipher(self, connection: sqlite3.Connection, *, create: bool = False) -> Fernet:
        try:
            if not self.key_path.is_file():
                # 已有密文而密钥丢失时不能生成新密钥覆盖故障。
                if not create or connection.execute("SELECT 1 FROM api_token_recovery_secrets LIMIT 1").fetchone():
                    raise TokenRecoveryUnavailable("token_recovery_key_unavailable")
                self.data_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
                try:
                    fd = os.open(self.key_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_BINARY", 0), 0o600)
                except FileExistsError:
                    pass
                else:
                    with os.fdopen(fd, "wb") as stream:
                        stream.write(Fernet.generate_key())
                    try:
                        self.key_path.chmod(0o600)
                    except OSError:
                        pass
            cipher = Fernet(self.key_path.read_bytes())
            if create:
                existing = connection.execute("SELECT s.encrypted_value,t.token_hash FROM api_token_recovery_secrets s "
                    "JOIN api_tokens t ON t.id=s.token_id LIMIT 1").fetchone()
                if existing:
                    value = cipher.decrypt(existing["encrypted_value"].encode("ascii"))
                    if not hmac.compare_digest(hashlib.sha256(value).hexdigest(), existing["token_hash"]):
                        raise TokenRecoveryUnavailable("token_recovery_key_unavailable")
            return cipher
        except InvalidToken as exc:
            raise TokenRecoveryUnavailable("token_recovery_key_unavailable") from exc
        except (OSError, ValueError) as exc:
            raise TokenRecoveryUnavailable("token_recovery_key_unavailable") from exc

    def save(self, connection: sqlite3.Connection, token_id: str, value: str) -> bool:
        if not self.settings(connection)["enabled"]:
            return False
        encrypted = self._cipher(connection, create=True).encrypt(value.encode("utf-8")).decode("ascii")
        connection.execute("INSERT INTO api_token_recovery_secrets(token_id,encrypted_value) VALUES(?,?) "
                           "ON CONFLICT(token_id) DO UPDATE SET encrypted_value=excluded.encrypted_value",
                           (token_id, encrypted))
        return True

    def read(self, connection: sqlite3.Connection, token_id: str) -> tuple[str, str | None]:
        if not self.settings(connection)["enabled"]:
            return "disabled", None
        row = connection.execute("SELECT encrypted_value FROM api_token_recovery_secrets WHERE token_id=?", (token_id,)).fetchone()
        if row is None:
            return "not_saved", None
        try:
            value = self._cipher(connection).decrypt(row["encrypted_value"].encode("ascii")).decode("utf-8")
        except (InvalidToken, UnicodeError, ValueError) as exc:
            raise TokenRecoveryUnavailable("token_recovery_secret_unavailable") from exc
        return "available", value
