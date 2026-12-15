"""Writable MCP config store backed by the configured mcp.d directory."""

from __future__ import annotations

import json
import hashlib
import logging
import os
import tempfile
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import yaml
from pydantic import ValidationError

from lingshu_gate.application.manifest_edit import restore_masked_mounts
from lingshu_gate.domain.dispatch_lock import DispatchLock
from lingshu_gate.domain.mcp_configuration_errors import McpConfigPartialError
from lingshu_gate.logging import log_event
from lingshu_gate.endpoint_security import REDACTED_ENDPOINT
from lingshu_gate.mcp_manifest import McpServerManifest, validate_manifest_for_write, with_new_manifest_defaults
from lingshu_gate.mcp_http_trust import McpHttpTrustStore, require_mcp_http_endpoint
from lingshu_gate.mcp_authorization_policy import record_config_identity, server_binding
from lingshu_gate.models import McpConfigListResponse, McpConfigResponse
from lingshu_gate.path_diagnostics import log_path_failure
from lingshu_gate.redaction import redact_text, redact_validation_errors

logger = logging.getLogger(__name__)
SUPPORTED_SUFFIXES = {".yaml", ".yml", ".json"}
SECRET_MASK = "***"
METADATA_SNAPSHOT_TTL_SECONDS = 30.0


@dataclass(frozen=True)
class McpInstanceMetadata:
    instance_id: str
    name: str


class McpConfigConflict(ValueError):
    """The saved draft changed after the edit session was opened."""


class McpConfigStore:
    """Read and write MCP Server Manifest files in config_dir."""

    def __init__(self, config_dir: Path, *, http_trust_store: McpHttpTrustStore | None = None) -> None:
        self.config_dir = config_dir
        self.http_trust_store = http_trust_store
        self.mutation_lock = DispatchLock()
        self._metadata_lock = threading.RLock()
        self._instance_metadata: tuple[McpInstanceMetadata, ...] | None = None
        self._metadata_index: dict[str, McpInstanceMetadata] = {}
        self._metadata_revision = 0
        self._metadata_built_at = 0.0
        self.invalidated_startup_identities: set[str] = set()
        if self.http_trust_store is not None:
            saved_endpoints: dict[str, str] = {}
            # 启动时对账已保存配置；外部替换文件不能恢复旧持续授权身份。
            try:
                paths = self._iter_files()
            except OSError as error:
                log_path_failure(
                    logger, component="configuration", phase="configuration_scan",
                    path=self.config_dir, error=error, directory=True,
                )
                raise
            for path in paths:
                try:
                    manifest = self._load_manifest(path)
                    self._record_authorization_identity(manifest, path, check_previous=True)
                    if manifest.transport.endpoint and manifest.id not in self.invalidated_startup_identities:
                        saved_endpoints[manifest.id] = manifest.transport.endpoint
                except (ValueError, OSError, ValidationError):
                    continue
            self.http_trust_store.migrate_saved_configs(saved_endpoints)

    def _record_authorization_identity(self, manifest: McpServerManifest, path: Path, *,
                                       replace: bool = False, check_previous: bool = False) -> None:
        if self.http_trust_store is None:
            return
        with self.http_trust_store.database.session() as connection:
            previous = connection.execute("SELECT binding FROM gate_mcp_authorization_identities WHERE server_id=?", (manifest.id,)).fetchone()
            if check_previous:
                try:
                    server_binding(connection, manifest.id)
                except ValueError:
                    replace = True
            binding = record_config_identity(connection, manifest.id, path,
                {"launch_type": manifest.launch.type, "transport": manifest.transport.type,
                 "endpoint": manifest.transport.endpoint if manifest.transport.type == "streamable_http" else None},
                replace=replace)
            if check_previous and previous is not None and previous["binding"] != binding:
                self.invalidated_startup_identities.add(manifest.id)
        self.http_trust_store.bind_pending(manifest.id, manifest.transport.endpoint)

    def invalidate_instance_metadata(self) -> None:
        with self.mutation_lock, self._metadata_lock:
            self._instance_metadata = None
            self._metadata_index = {}
            self._metadata_revision += 1

    def _read_instance_metadata(self) -> tuple[McpInstanceMetadata, ...]:
        records = []
        # 过期重读与单项查找一样，只在这次扫描中复用根目录。各文件仍独立检查路径和内容。
        root = os.path.realpath(self.config_dir)
        for path in self._iter_files():
            try:
                manifest = self._load_manifest(path, scan_root=root)
                records.append(McpInstanceMetadata(manifest.id, manifest.name or manifest.id))
            except Exception:  # noqa: BLE001 - invalid files cannot become available members
                log_event(logger, logging.ERROR, "gate.mcp.config_metadata_error", "Invalid MCP instance metadata", path=str(path))
        return tuple(records)

    def _publish_instance_metadata(self, records: tuple[McpInstanceMetadata, ...]) -> None:
        changed = records != self._instance_metadata
        self._instance_metadata = records
        self._metadata_index = {item.instance_id: item for item in records}
        self._metadata_built_at = time.monotonic()
        # A TTL reread is not a directory change. Explicit writes still advance
        # the revision in invalidate_instance_metadata, even for identical IDs
        # and names; changed external metadata advances it here.
        if changed:
            self._metadata_revision += 1

    def instance_metadata(self, *, refresh: bool = False) -> tuple[McpInstanceMetadata, ...]:
        """Cache only immutable IDs/names; never credentials, manifests or authority."""
        with self.mutation_lock.read_lock(), self._metadata_lock:
            if (refresh or self._instance_metadata is None
                    or time.monotonic() - self._metadata_built_at >= METADATA_SNAPSHOT_TTL_SECONDS):
                self._publish_instance_metadata(self._read_instance_metadata())
            assert self._instance_metadata is not None
            return self._instance_metadata

    def selected_instance_metadata(self, instance_ids: set[str]) -> tuple[int, dict[str, str]]:
        """Build cold metadata outside the mutation lock, then publish by revision CAS."""
        for _ in range(3):
            with self.mutation_lock.read_lock(), self._metadata_lock:
                revision = self._metadata_revision
                if (self._instance_metadata is not None
                        and time.monotonic() - self._metadata_built_at < METADATA_SNAPSHOT_TTL_SECONDS):
                    return revision, {instance: self._metadata_index[instance].name for instance in instance_ids
                                      if instance in self._metadata_index}
            records = self._read_instance_metadata()
            with self.mutation_lock.read_lock(), self._metadata_lock:
                if revision != self._metadata_revision:
                    continue
                self._publish_instance_metadata(records)
                return self._metadata_revision, {instance: self._metadata_index[instance].name for instance in instance_ids
                                                 if instance in self._metadata_index}
        raise McpConfigConflict("Instance metadata changed repeatedly; retry the read.")

    def metadata_snapshot_current(self, revision: int) -> bool:
        with self.mutation_lock.read_lock(), self._metadata_lock:
            return revision == self._metadata_revision

    def metadata_revision(self) -> int:
        """Structural invalidation marker; contains no credentials or authority."""
        with self.mutation_lock.read_lock(), self._metadata_lock:
            return self._metadata_revision

    def list_configs(self) -> McpConfigListResponse:
        configs: list[McpConfigResponse] = []
        errors: list[str] = []
        for path in self._iter_files():
            try:
                configs.append(self._to_response(path))
            except Exception as exc:  # noqa: BLE001 - list should continue after one bad file
                safe_error = redact_text(str(exc))
                error = f"{path.name}: {safe_error}"
                errors.append(error)
                log_event(logger, logging.ERROR, "gate.mcp.config_read_error", "Failed to read MCP config", path=str(path), error=safe_error, exc_info=True)
        return McpConfigListResponse(configs=configs, errors=errors)

    def get_config(self, server_id: str) -> McpConfigResponse:
        self._validate_server_id(server_id)
        path = self._find_path(server_id)
        if not path:
            raise KeyError(f"MCP config not found: {server_id}")
        return self._to_response(path)

    def load_manifest(self, server_id: str) -> McpServerManifest:
        """读取供内部运行时使用的未脱敏 Manifest；不得直接返回给 API 调用方。"""

        self._validate_server_id(server_id)
        path = self._find_path(server_id)
        if not path:
            raise KeyError(f"MCP config not found: {server_id}")
        return self._load_manifest(path)

    def save_config(self, manifest_data: dict[str, Any], *, expected_id: str | None = None, overwrite: bool = False, expected_digest: str | None = None) -> McpConfigResponse:
        with self.mutation_lock:
            try:
                return self._save_config(manifest_data, expected_id=expected_id, overwrite=overwrite, expected_digest=expected_digest)
            finally:
                self.invalidate_instance_metadata()

    def save_config_with_http_trust(self, manifest_data: dict[str, Any], *, trust_plan: dict[str, Any], actor_id: str,
                                    expected_id: str | None = None, overwrite: bool = False,
                                    expected_digest: str | None = None) -> McpConfigResponse:
        """One explicit management save; unfinished file/DB work fails closed."""
        with self.mutation_lock:
            try:
                return self._save_config(manifest_data, expected_id=expected_id, overwrite=overwrite,
                                         expected_digest=expected_digest, trust_plan=trust_plan, actor_id=actor_id)
            finally:
                self.invalidate_instance_metadata()

    def _save_config(self, manifest_data: dict[str, Any], *, expected_id: str | None = None, overwrite: bool = False,
                     expected_digest: str | None = None, trust_plan: dict[str, Any] | None = None,
                     actor_id: str | None = None) -> McpConfigResponse:
        manifest_id = str(manifest_data.get("id", ""))
        self._validate_server_id(manifest_id)
        if expected_id and manifest_id != expected_id:
            raise ValueError(f"Manifest id mismatch: expected {expected_id}, got {manifest_id}")

        existing_path = self._find_path(manifest_id)
        if existing_path is not None:
            existing_path = self._checked_path(existing_path)
        if expected_digest is not None and (existing_path is None or hashlib.sha256(existing_path.read_bytes()).hexdigest() != expected_digest):
            raise McpConfigConflict("MCP configuration changed; reopen the saved configuration before updating")
        if existing_path and not overwrite:
            raise FileExistsError(f"MCP config already exists: {manifest_id}")
        if existing_path:
            existing_raw = self._load_raw(existing_path)
            manifest_data = self._preserve_masked_env(manifest_data, existing_raw)
        else:
            manifest_data = with_new_manifest_defaults(manifest_data)

        manifest = (validate_manifest_for_write(manifest_data, check_http_trust=False) if trust_plan is not None
                    else _validate_manifest(manifest_data, for_write=True, http_trust_store=self.http_trust_store))
        if trust_plan is not None:
            if self.http_trust_store is None or actor_id is None:
                raise ValueError("HTTP configuration management is unavailable")
            if (trust_plan["server_id"] != manifest.id or trust_plan["endpoint"] != manifest.transport.endpoint
                    or bool(trust_plan["creating"]) != (existing_path is None)):
                raise McpConfigConflict("HTTP permission plan does not match the saved configuration")
            self.http_trust_store.check_plan(trust_plan)
            if trust_plan["change"] in {"authorize", "retire"}:
                self.http_trust_store.require_admin(actor_id)
        replace_identity = existing_path is None
        if existing_path and self.http_trust_store is not None:
            with self.http_trust_store.database.session() as connection:
                try:
                    server_binding(connection, manifest.id)
                except ValueError:
                    replace_identity = True
        self.config_dir.mkdir(parents=True, exist_ok=True)
        path = self._checked_path(existing_path or self.config_dir / f"{manifest.id}.yaml")
        self._write_manifest(path, manifest.model_dump(mode="json", exclude={"manifest_path"}))
        try:
            self._record_authorization_identity(manifest, path, replace=replace_identity)
            if trust_plan is not None:
                assert self.http_trust_store is not None and actor_id is not None
                self.http_trust_store.apply_saved_configuration(trust_plan, actor_id=actor_id)
        except Exception as exc:
            if trust_plan is not None:
                raise McpConfigPartialError(manifest.id, hashlib.sha256(path.read_bytes()).hexdigest()) from exc
            raise
        saved = self._load_manifest(path)
        log_event(logger, logging.INFO, "gate.mcp.config_saved", "MCP config saved", server_id=saved.id, path=str(path), overwrite=bool(existing_path))
        return self._to_response(path)

    def check_http_trust(self, manifest: McpServerManifest) -> None:
        if manifest.transport.endpoint:
            require_mcp_http_endpoint(manifest.id, manifest.transport.endpoint, self.http_trust_store, allow_pending=True)

    def delete_config(self, server_id: str) -> McpConfigResponse:
        with self.mutation_lock:
            try:
                return self._delete_config(server_id)
            finally:
                self.invalidate_instance_metadata()

    def _delete_config(self, server_id: str) -> McpConfigResponse:
        self._validate_server_id(server_id)
        path = self._find_path(server_id)
        if not path:
            raise KeyError(f"MCP config not found: {server_id}")
        path = self._checked_path(path)
        response = self._to_response(path)
        path.unlink()
        try:
            if self.http_trust_store is not None:
                self.http_trust_store.retire_deleted(server_id)
                self.http_trust_store.database.execute("DELETE FROM gate_mcp_authorization_identities WHERE server_id=?", (server_id,))
        except Exception as exc:
            raise McpConfigPartialError(server_id, None, deleted=True) from exc
        log_event(logger, logging.INFO, "gate.mcp.config_deleted", "MCP config deleted", server_id=server_id, path=str(path))
        return response

    def _iter_files(self) -> list[Path]:
        try:
            entries = os.scandir(self.config_dir)
        except FileNotFoundError:
            return []
        # 复用枚举结果中的文件类型，保留原来的排序与逐文件路径校验。
        with entries:
            return sorted(Path(entry.path) for entry in entries
                          if os.path.splitext(entry.name)[1].lower() in SUPPORTED_SUFFIXES and entry.is_file())

    def _find_path(self, server_id: str) -> Path | None:
        # 只在本次查找中固定根目录。每个候选仍解析真实路径，写入前还会独立复核。
        root = os.path.realpath(self.config_dir)
        for path in self._iter_files():
            try:
                raw = self._load_raw(path, scan_root=root)
            except Exception:
                continue
            if str(raw.get("id", "")) == server_id:
                return path
        for suffix in (".yaml", ".yml", ".json"):
            candidate = self._checked_path(self.config_dir / f"{server_id}{suffix}", scan_root=root)
            if candidate.exists():
                return candidate
        return None

    def _load_manifest(self, path: Path, *, scan_root: str | None = None) -> McpServerManifest:
        raw = self._load_raw(path, scan_root=scan_root)
        manifest = _validate_manifest(raw)
        manifest.manifest_path = path
        return manifest

    def _checked_path(self, path: Path, *, scan_root: str | None = None) -> Path:
        # Resolve before checking the directory boundary: lexical prefixes and
        # server-ID validation alone cannot contain a symlinked configuration.
        root = scan_root if scan_root is not None else os.path.realpath(self.config_dir)
        normalized = os.path.realpath(path)
        if not normalized.startswith(os.path.join(root, "")) or os.path.dirname(normalized) != root:
            raise ValueError("MCP configuration must be a direct file in config_dir")
        return Path(normalized)

    def _load_raw(self, path: Path, *, content: bytes | None = None, scan_root: str | None = None) -> dict[str, Any]:
        path = self._checked_path(path, scan_root=scan_root)
        text = (path.read_bytes() if content is None else content).decode("utf-8")
        if path.suffix.lower() == ".json":
            data = json.loads(text)
        else:
            data = yaml.safe_load(text) or {}
        if not isinstance(data, dict):
            raise ValueError("Manifest root must be an object")
        return data

    def _write_manifest(self, path: Path, data: dict[str, Any]) -> None:
        path = self._checked_path(path)
        if path.suffix.lower() == ".json":
            content = json.dumps(data, ensure_ascii=False, indent=2) + "\n"
        else:
            content = yaml.safe_dump(data, allow_unicode=True, sort_keys=False)

        temporary_path: Path | None = None
        try:
            # Windows 上必须先关闭临时文件句柄，再通过 os.replace 原子替换目标文件。
            with tempfile.NamedTemporaryFile(
                mode="w",
                encoding="utf-8",
                dir=path.parent,
                prefix=f".{path.name}.",
                suffix=".tmp",
                delete=False,
            ) as temporary_file:
                temporary_path = Path(temporary_file.name)
                temporary_file.write(content)
                temporary_file.flush()
                os.fsync(temporary_file.fileno())
            os.replace(temporary_path, path)
        except BaseException:
            if temporary_path is not None:
                try:
                    temporary_path.unlink(missing_ok=True)
                except OSError as cleanup_error:
                    log_event(
                        logger,
                        logging.WARNING,
                        "gate.mcp.config_temp_cleanup_error",
                        "Failed to clean temporary MCP config",
                        path=str(temporary_path),
                        error=str(cleanup_error),
                    )
            raise

    def _to_response(self, path: Path) -> McpConfigResponse:
        # The manifest and CAS digest come from the same opened file snapshot,
        # even if a writer atomically replaces the path while it is read.
        path = self._checked_path(path)
        content = path.read_bytes()
        manifest = _validate_manifest(self._load_raw(path, content=content))
        manifest.manifest_path = path
        suffix = path.suffix.lower().lstrip(".") or "yaml"
        return McpConfigResponse(id=manifest.id, path=str(path), format=suffix, manifest=manifest.safe_dict(), digest=hashlib.sha256(content).hexdigest())

    def _preserve_masked_env(self, new_data: dict[str, Any], existing_data: dict[str, Any]) -> dict[str, Any]:
        new_copy = restore_masked_mounts(new_data, existing_data)
        new_launch = dict(new_copy.get("launch") or {})
        existing_launch = existing_data.get("launch") if isinstance(existing_data.get("launch"), dict) else {}
        for field_name in ("env", "environment"):
            new_env = new_launch.get(field_name)
            old_env = existing_launch.get(field_name) if isinstance(existing_launch, dict) else None
            if not isinstance(new_env, dict) or not isinstance(old_env, dict):
                continue
            merged = dict(new_env)
            for key, value in new_env.items():
                if value == SECRET_MASK and key in old_env:
                    merged[key] = old_env[key]
            new_launch[field_name] = merged
        new_copy["launch"] = new_launch

        # 安全响应同样会掩码 HTTP headers；回滚/编辑时必须保留磁盘中的真实值。
        new_transport = dict(new_copy.get("transport") or {})
        raw_existing_transport = existing_data.get("transport")
        existing_transport: dict[str, Any] = (
            dict(raw_existing_transport)
            if isinstance(raw_existing_transport, dict)
            else {}
        )
        new_headers = new_transport.get("headers")
        old_headers = existing_transport.get("headers")
        if isinstance(new_headers, dict) and isinstance(old_headers, dict):
            merged_headers = dict(new_headers)
            for key, value in new_headers.items():
                if value == SECRET_MASK and key in old_headers:
                    merged_headers[key] = old_headers[key]
            new_transport["headers"] = merged_headers
        if new_transport.get("endpoint") == REDACTED_ENDPOINT and isinstance(
            existing_transport.get("endpoint"),
            str,
        ):
            new_transport["endpoint"] = existing_transport["endpoint"]
        new_copy["transport"] = new_transport
        return new_copy

    def _validate_server_id(self, server_id: str) -> None:
        try:
            McpServerManifest.model_validate(
                {
                    "id": server_id,
                    "launch": {"type": "managed_process", "command": "placeholder"},
                    "transport": {"type": "stdio"},
                }
            )
        except ValidationError as exc:
            raise ValueError("server_id must match ^[a-zA-Z0-9_.-]+$") from exc


def _validate_manifest(data: dict[str, Any], *, for_write: bool = False, http_trust_store: McpHttpTrustStore | None = None) -> McpServerManifest:
    try:
        return validate_manifest_for_write(data, http_trust_store=http_trust_store) if for_write else McpServerManifest.model_validate(data)
    except ValidationError as exc:
        errors = redact_validation_errors(exc.errors())
        raise ValueError(redact_text(f"Manifest validation failed: {errors}")) from None
