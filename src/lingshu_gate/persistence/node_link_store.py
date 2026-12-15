"""节点配置和密钥落盘。对端名片与共享不能更新本机身份。"""

from __future__ import annotations

import json
import os
import sqlite3
import stat
import time
from collections.abc import Callable
from pathlib import Path
from uuid import uuid4

from cryptography.fernet import Fernet, InvalidToken

from lingshu_gate.auth import iso_now
from lingshu_gate.database import SQLiteDatabase
from lingshu_gate.domain.node_links import Network
from lingshu_gate.transports.node_link import NodeIdentity, NodeLinkError


class NodeLinkStore:
    def __init__(self, database: SQLiteDatabase, data_dir: Path) -> None:
        self.database = database
        self.key_path = data_dir / "node-identity.key"

    def _cipher(self, *, create: bool = False) -> Fernet:
        try:
            if create:
                self.key_path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
                try:
                    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_BINARY", 0)
                    fd = os.open(self.key_path, flags, 0o600)
                except FileExistsError:
                    pass
                else:
                    with os.fdopen(fd, "wb") as stream:
                        stream.write(Fernet.generate_key())
                        stream.flush()
                        os.fsync(stream.fileno())
            # 与内置授权服务器相同，拒绝链接、特殊文件和向组或其他用户开放的 POSIX 密钥。
            metadata = self.key_path.lstat()
            if not stat.S_ISREG(metadata.st_mode) or metadata.st_size != 44:
                raise NodeLinkError("node_identity_invalid")
            flags = os.O_RDONLY | getattr(os, "O_BINARY", 0) | getattr(os, "O_NOFOLLOW", 0)
            with os.fdopen(os.open(self.key_path, flags), "rb") as stream:
                opened = os.fstat(stream.fileno())
                if (not os.path.samestat(metadata, opened) or not stat.S_ISREG(opened.st_mode)
                        or (os.name == "posix" and stat.S_IMODE(opened.st_mode) & 0o077)):
                    raise NodeLinkError("node_identity_invalid")
                return Fernet(stream.read(45))
        except (ValueError, OSError):
            raise NodeLinkError("node_identity_invalid") from None

    def load(self) -> tuple[int, Network | None, NodeIdentity | None]:
        row = self.database.query_one("SELECT * FROM node_link_settings WHERE id=1")
        if not row:
            return 0, None, None
        try:
            network = Network.model_validate_json(row["config_json"])
            identity = NodeIdentity.from_bytes(self._cipher().decrypt(row["encrypted_identity"]))
            if identity.node_id != network.local.node_id or any(
                key != peer.card.node_id or key == network.local.node_id for key, peer in network.peers.items()
            ):
                raise NodeLinkError("node_identity_invalid")
            return row["revision"], network, identity
        except (ValueError, InvalidToken, TypeError):
            raise NodeLinkError("node_identity_invalid") from None

    def save(self, *, expected_revision: int, network: Network, identity: NodeIdentity,
             actor_id: str, action: str, target_id: str, refresh: Callable[[], None]) -> int:
        with self.database.session() as connection:
            connection.execute("BEGIN IMMEDIATE")
            refresh()
            row = connection.execute("SELECT revision FROM node_link_settings WHERE id=1").fetchone()
            if (row[0] if row else 0) != expected_revision:
                raise NodeLinkError("node_revision_conflict")
            revision = expected_revision + 1
            if row is None:
                encrypted = self._cipher(create=True).encrypt(identity.private_bytes())
                connection.execute("INSERT INTO node_link_settings VALUES(1,?,?,?)",
                                   (revision, network.model_dump_json(), encrypted))
            else:
                connection.execute("UPDATE node_link_settings SET revision=?, config_json=? WHERE id=1",
                                   (revision, network.model_dump_json()))
            self._record(connection, action, target_id, actor_id, revision)
            return revision

    @staticmethod
    def _record(connection: sqlite3.Connection, action: str, target_id: str, actor_id: str, revision: int) -> None:
        connection.execute("""INSERT INTO events
            (id,type,source,subject_type,subject_id,payload_json,created_at) VALUES (?,?,?,?,?,?,?)""",
            (str(uuid4()), f"gate.node_link.{action}", "node_link", "node", target_id,
             json.dumps({"actor_id": actor_id, "revision": revision}), iso_now()))

    def record_sync(self, target_id: str, actor_id: str, revision: int) -> None:
        with self.database.session() as connection:
            self._record(connection, "sync", target_id, actor_id, revision)

    def claim(self, peer_id: str, request_id: str) -> None:
        # 在业务派发前独立提交。即使进程重启或响应丢失，也不能在签名有效期内重放。
        now = int(time.time())
        with self.database.session() as connection:
            connection.execute("BEGIN IMMEDIATE")
            connection.execute("DELETE FROM node_link_receipts WHERE expires_at<=?", (now,))
            if connection.execute("SELECT COUNT(*) FROM node_link_receipts WHERE node_id=?", (peer_id,)).fetchone()[0] >= 32768:
                raise NodeLinkError("node_busy")
            saved = connection.execute("INSERT OR IGNORE INTO node_link_receipts VALUES(?,?,?)",
                                       (peer_id, request_id, now + 300))
            if saved.rowcount != 1:
                raise NodeLinkError("node_replayed")
