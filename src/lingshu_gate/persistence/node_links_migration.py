"""节点互联配置与短期请求去重。单机安装保持空表，不生成密钥。"""

from __future__ import annotations

import sqlite3

NODE_LINKS_MIGRATION_ID = "0027_node_links"


def apply_node_links_migration(connection: sqlite3.Connection) -> None:
    connection.execute("""CREATE TABLE node_link_settings (
        id INTEGER PRIMARY KEY CHECK(id=1),
        revision INTEGER NOT NULL CHECK(revision>0),
        config_json TEXT NOT NULL,
        encrypted_identity BLOB NOT NULL
    )""")
    connection.execute("""CREATE TABLE node_link_receipts (
        node_id TEXT NOT NULL,
        request_id TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        PRIMARY KEY(node_id,request_id)
    ) WITHOUT ROWID""")
    connection.execute("CREATE INDEX node_link_expiry ON node_link_receipts(expires_at)")
