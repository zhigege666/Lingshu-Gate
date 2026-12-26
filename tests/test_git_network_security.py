"""Offline policy/contract tests. No real Git, proxy, dependency or SSH operation."""

from __future__ import annotations

import io
import json
import stat
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
import zipfile

import httpx2
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import ValidationError

from lingshu_gate.access_control import AccessControlStore
from lingshu_gate.build_deploy import LocalExecutionBlocked
from lingshu_gate.auth import AuthPrincipal
from lingshu_gate.credential_store import CredentialStore
from lingshu_gate.database import SQLiteDatabase
from lingshu_gate.git_import_mcp import GitImportService, ProxyTest
from lingshu_gate.git_source import GitSourceInput, repository_rule, snapshot_inventory, validate_resolved_addresses, verify_git_snapshot
from lingshu_gate.interfaces.control_api.network_routes import register_network_routes
from lingshu_gate.network_settings import NetworkDefaults, NetworkSelection, NetworkSettingsStore, ProfileWrite
from lingshu_gate.observability_store import ObservabilityStore
from lingshu_gate.ports.safe_network_executor import REQUIRED_CAPABILITIES, SafeExecutionCancelled, require_proxy_support, require_safe_executor
from lingshu_gate.project_delivery_mcp import ProjectDeliveryMcpService
from lingshu_gate.project_uploads import ProjectUploadStore
from lingshu_gate.registry import ToolExecutionError, ToolInvocationContext

SHA = "a" * 40
URL = "https://github.com/example/repository.git"


def archive(entries: dict[str, bytes]) -> bytes:
    content = io.BytesIO()
    with zipfile.ZipFile(content, "w", compression=zipfile.ZIP_DEFLATED) as zipped:
        for name, data in entries.items():
            zipped.writestr(name, data)
    return content.getvalue()


class Queue:
    def __init__(self):
        self.jobs = []

    def submit(self, action, *args):
        self.jobs.append((action, args))

    def run(self):
        action, args = self.jobs.pop(0)
        action(*args)


class FakeExecutor:
    capabilities = REQUIRED_CAPABILITIES
    proxy_schemes = {"git": frozenset({"http", "https", "socks5", "socks5h"}), "npm": frozenset({"http", "https"}), "python": frozenset({"http", "https"})}

    def __init__(self):
        self.export_error = None
        self.resolve_error = None
        self.commit = SHA
        self.exports = []
        self.probes = []
        self.content = archive({"package.json": b'{"name":"example","bin":{"example":"bin/ssh-mcp.mjs"}}', "bin/ssh-mcp.mjs": b"export {};"})

    def resolve_commit(self, request, **kwargs):
        if self.resolve_error:
            raise self.resolve_error
        return self.commit

    def export_snapshot(self, request, **kwargs):
        self.exports.append(json.loads(json.dumps(request)))
        if self.export_error:
            raise self.export_error
        return self.content

    def probe(self, target, **kwargs):
        self.probes.append((target, kwargs))
        return {"ok": True, "body": "must not be returned", "headers": {"token": "must not be returned"}}


@pytest.fixture
def services(tmp_path):
    database = SQLiteDatabase("", tmp_path)
    audit = ObservabilityStore(database)
    credentials = CredentialStore(tmp_path)
    network = NetworkSettingsStore(database, tmp_path, credentials, audit)
    uploads = ProjectUploadStore(database, tmp_path)
    queue = Queue()
    delivery = ProjectDeliveryMcpService(database, tmp_path, uploads, SimpleNamespace(executor=queue, _require_local_execution=lambda operation: None), None, None, audit)
    executor = FakeExecutor()
    imports = GitImportService(delivery, network, executor=executor)
    context = ToolInvocationContext(actor_id="actor-one", username="operator", auth_type="session", token_id=None, correlation_id="correlation", permissions=("operations.manage", "network.use", "tools.invoke"))
    return SimpleNamespace(database=database, network=network, credentials=credentials, audit=audit, uploads=uploads, queue=queue, delivery=delivery, executor=executor, imports=imports, context=context, root=tmp_path)


@pytest.mark.parametrize("url", [
    "file:///etc/passwd", "git://github.com/example/repo", "ext::sh -c whoami", "git@github.com:example/repo",
    "ssh://git@github.com/example/repo", "https://user:password@github.com/example/repo", "https://github.com/example/repo?token=x",
    "https://github.com/example/repo#token=x", "https://github.com/example/%2e%2e/repo", "https://github.com/example/../repo",
    "https://github.com/example\\repo", "https://github.com/example/repo\n--config=x", "https://github.com/",
])
def test_git_protocol_url_and_credential_injection_rejected(url):
    with pytest.raises(ValidationError):
        GitSourceInput(repository_url=url)


@pytest.mark.parametrize("ref", ["--upload-pack=sh", "HEAD~1", "branch..bad", "a:b", "a@{1}", "a//b", "x.lock", ".hidden", "a/.hidden", "a\nb"])
def test_git_ref_injection_rejected(ref):
    with pytest.raises(ValidationError):
        GitSourceInput(repository_url=URL, ref=ref)


@pytest.mark.parametrize("root", ["../secret", "/etc", "C:/users", "a/../../b", "a\\b", "a//b", ".git/hooks"])
def test_project_subdirectory_escape_rejected(root):
    with pytest.raises(ValidationError):
        GitSourceInput(repository_url=URL, project_root=root)


@pytest.mark.parametrize("value", ["a" * 7, "A" * 40, "-" + SHA, SHA + "^{commit}"])
def test_commit_must_be_exact_full_sha(value):
    with pytest.raises(ValidationError):
        GitSourceInput(repository_url=URL, ref_type="commit", ref=value)


def test_core_role_blocks_git_resolution_import_and_probe_even_with_fake_executor(services):
    def deny(operation):
        raise LocalExecutionBlocked(operation, "core")
    services.delivery.builds._require_local_execution = deny
    response = services.imports.plan({"repository_url": URL}, services.context)
    assert response["status"] == "blocked"
    assert services.executor.exports == []
    assert not services.queue.jobs


def test_explicit_host_policy_and_private_dns_are_required():
    with pytest.raises(ToolExecutionError, match="host/port"):
        repository_rule("https://git.example.invalid/project/repository", NetworkDefaults().model_dump()["git_hosts"])
    rule = {"host": "git.example.invalid", "port": 443, "private_cidrs": ["10.20.0.0/16"]}
    validate_resolved_addresses(rule, ["10.20.1.4"])
    for addresses in (["10.21.1.4"], ["127.0.0.1"], ["169.254.169.254"], ["::ffff:127.0.0.1"], ["100.100.100.200"], ["93.184.216.34", "10.21.1.4"]):
        with pytest.raises(ValueError):
            validate_resolved_addresses(rule, addresses)


@pytest.mark.parametrize("entry", ["../file", "/file", ".env", ".ssh/id_ed25519", ".npmrc", "source/secret.pem"])
def test_snapshot_path_and_sensitive_file_rejection(entry):
    with pytest.raises(ValueError):
        snapshot_inventory(archive({entry: b"secret"}), ".")


def test_snapshot_links_submodules_lfs_and_possible_tokens_rejected():
    stream = io.BytesIO()
    with zipfile.ZipFile(stream, "w") as zipped:
        link = zipfile.ZipInfo("link")
        link.create_system = 3
        link.external_attr = (stat.S_IFLNK | 0o777) << 16
        zipped.writestr(link, "../../secret")
    with pytest.raises(ValueError):
        snapshot_inventory(stream.getvalue(), ".")
    for name, data in [(".gitmodules", b"[submodule]"), ("pointer", b"version https://git-lfs.github.com/spec/v1\n"), ("secret", b"-----BEGIN PRIVATE KEY-----")]:
        with pytest.raises(ValueError):
            snapshot_inventory(archive({name: data}), ".")


def test_compressed_network_material_and_resource_limits_rejected():
    with pytest.raises(ValueError, match="network material"):
        snapshot_inventory(archive({"file": b"http://proxy.example.invalid:8080"}), ".", forbidden_values=["http://proxy.example.invalid:8080"])
    content = archive({"a": b"a", "b": b"b"})
    with patch("lingshu_gate.git_source.MAX_FILES", 1), pytest.raises(ValueError, match="file count"):
        snapshot_inventory(content, ".")
    with patch("lingshu_gate.git_source.MAX_EXTRACTED_BYTES", 1), pytest.raises(ValueError, match="expanded"):
        snapshot_inventory(content, ".")
    with patch("lingshu_gate.git_source.MAX_ZIP_BYTES", 1), pytest.raises(ValueError, match="compressed"):
        snapshot_inventory(content, ".")


def profile(services, scheme="http"):
    return services.network.save_profile(ProfileWrite(name="Example network", endpoint=f"{scheme}://proxy.example.invalid:8080"), "admin")


def test_profile_values_encrypted_redacted_audited_and_cas_protected(services):
    saved = profile(services)
    response = json.dumps(services.network.profiles())
    assert "proxy.example.invalid" not in response
    assert '"endpoint_masked": "***"' in response
    raw = (services.root / "private-network-profiles" / "credentials.json").read_text()
    assert "proxy.example.invalid" not in raw
    assert "proxy.example.invalid" not in json.dumps([dict(row) for row in services.database.query_all("SELECT * FROM events")])
    with pytest.raises(ToolExecutionError) as error:
        services.network.save_profile(ProfileWrite(name="Other", endpoint="http://other.example.invalid:8080", expected_version=0), "admin", saved["id"])
    assert error.value.code == "network_version_conflict"
    assert services.network.profiles()[0]["version"] == 1


def test_inherit_direct_profile_and_pinned_revision_semantics(services):
    saved = profile(services)
    pick = NetworkSelection(mode="profile", profile_id=saved["id"], version=1)
    services.network.save_defaults(NetworkDefaults(git=pick), 0, "admin")
    frozen = services.network.freeze(NetworkSelection(), NetworkSelection())
    assert frozen["git"]["version"] == 1 and frozen["install"]["mode"] == "direct"
    assert services.network.resolve({"mode": "direct"}, "git")["mode"] == "direct"
    services.network.retain(frozen, "queued", "task")
    services.network.save_profile(ProfileWrite(name="Changed", endpoint="https://other.example.invalid:443", enabled=False, expected_version=1), "admin", saved["id"])
    services.network.validate_frozen(frozen)
    assert services.network.execution_material(frozen, "git")["proxy"] == "http://proxy.example.invalid:8080"
    with pytest.raises(ToolExecutionError) as blocked:
        services.network.resolve({"mode": "inherit"}, "git")
    assert blocked.value.code == "network_profile_disabled"
    with pytest.raises(ToolExecutionError) as blocked:
        services.network.delete_profile(saved["id"], 2, "admin")
    assert blocked.value.code == "network_profile_in_use"


def test_registry_index_separate_from_proxy_and_defaults_cas(services):
    saved = profile(services)
    body = NetworkDefaults(install=NetworkSelection(mode="profile", profile_id=saved["id"]), npm_registry="https://registry.example.invalid/", python_index="https://index.example.invalid/simple/")
    configured = services.network.save_defaults(body, 0, "admin")
    assert configured["defaults"]["install"]["profile_id"] == saved["id"]
    assert configured["defaults"]["npm_registry"] == body.npm_registry
    with pytest.raises(ToolExecutionError) as error:
        services.network.save_defaults(NetworkDefaults(), 0, "admin")
    assert error.value.code == "network_version_conflict"


def test_changed_credential_reference_fails_closed(services):
    services.credentials.save_credential(name="Repository", value="first-value", credential_id="repo")
    prepared = services.imports.plan({"repository_url": URL, "credential_ref": "repo"}, services.context)
    services.credentials.save_credential(name="Repository", value="second-value", credential_id="repo")
    with pytest.raises(ToolExecutionError) as error:
        services.imports.create({"plan_id": prepared["plan_id"], "plan_digest": prepared["plan_digest"], "idempotency_key": "changed-credential-001", "confirmed": True}, services.context)
    assert error.value.code == "git_credential_changed"
    assert not services.queue.jobs


def test_missing_safe_executor_does_not_call_host_git_or_queue(services):
    services.imports.executor = None
    with patch("subprocess.Popen") as process, patch("subprocess.run") as run:
        planned = services.imports.plan({"repository_url": URL}, services.context)
    assert planned["status"] == "blocked" and planned["commit_sha"] is None
    assert planned["error"]["code"] == "safe_executor_unavailable"
    process.assert_not_called()
    run.assert_not_called()
    assert not services.queue.jobs
    with pytest.raises(ToolExecutionError):
        require_safe_executor(SimpleNamespace(capabilities=frozenset()))


def test_exact_commit_plan_snapshot_and_reanalysis_preserve_provenance(services):
    planned = services.imports.plan({"repository_url": URL}, services.context)
    body = {"plan_id": planned["plan_id"], "plan_digest": planned["plan_digest"], "idempotency_key": "git-source-import-001", "confirmed": True}
    created = services.imports.create(body, services.context)
    replay = services.imports.create(body, services.context)
    assert replay["import_id"] == created["import_id"] and len(services.queue.jobs) == 1
    services.executor.commit = "b" * 40  # Moving ref cannot change the acquired plan.
    services.queue.run()
    result = services.imports.status({"import_id": created["import_id"]}, services.context)
    assert result["status"] == "success"
    assert services.executor.exports[0]["commit_sha"] == SHA
    analysis = services.uploads.get_upload(result["upload_id"])["analysis"]
    assert analysis["git_source"]["commit_sha"] == SHA
    assert len(analysis["source_sha256"]) == len(analysis["file_list_sha256"]) == 64
    assert services.uploads.analyze_upload(result["upload_id"])["analysis"]["delivery_network"] == analysis["delivery_network"]
    owner = services.database.query_one("SELECT owner_id FROM project_delivery_resource_owners WHERE resource_id=?", (result["upload_id"],))
    assert owner[0] == services.context.actor_id


@pytest.mark.parametrize("selected_root", [".", "repository", "repository/nested"])
def test_git_reanalysis_keeps_explicit_inventory_root_and_detects_real_changes(services, selected_root):
    services.executor.content = archive({
        "README.md": b"Repository overview",
        "repository/nested/package.json": b'{"name":"example","bin":{"example":"bin/server.mjs"}}',
        "repository/nested/bin/server.mjs": b"export {};",
    })
    planned = services.imports.plan({"repository_url": URL, "project_root": selected_root}, services.context)
    created = services.imports.create({"plan_id": planned["plan_id"], "plan_digest": planned["plan_digest"], "idempotency_key": "nested-root-import-001", "confirmed": True}, services.context)
    services.queue.run()
    result = services.imports.status({"import_id": created["import_id"]}, services.context)
    assert result["status"] == "success"
    before = services.uploads.get_upload(result["upload_id"])
    verify_git_snapshot(before)
    after = services.uploads.analyze_upload(result["upload_id"])
    assert after["root_dir"] == before["root_dir"]
    assert after["analysis"]["project_root_dir"] == before["root_dir"]
    for field in ("git_source", "included_files", "file_list_sha256", "source_sha256", "delivery_network"):
        assert after["analysis"][field] == before["analysis"][field]
    verify_git_snapshot(after)
    entrypoint = next(Path(after["root_dir"]).rglob("server.mjs"))
    entrypoint.write_text("export const changed = true;")
    with pytest.raises(ToolExecutionError) as error:
        verify_git_snapshot(services.uploads.analyze_upload(result["upload_id"]))
    assert error.value.code == "git_snapshot_changed"
    # The default ZIP analyzer still unwraps nested projects.
    zipped = services.uploads.save_zip(filename="nested.zip", content=services.executor.content)
    assert Path(zipped["root_dir"]).parts[-2:] == ("repository", "nested")


def test_http_successful_git_plan_has_secret_safe_actor_digest_audit(services):
    saved = profile(services)
    app = FastAPI()
    principal = AuthPrincipal(id=services.context.actor_id, username="operator", role="operator", permissions=services.context.permissions)
    register_network_routes(app, network=services.network, imports=services.imports, auth=SimpleNamespace(authenticate_request=lambda request: principal), access=AccessControlStore(services.database))
    response = TestClient(app).post("/v1/projects/git/plan", json={"repository_url": URL, "git_network": {"mode": "profile", "profile_id": saved["id"], "version": 1}})
    assert response.status_code == 200
    planned = response.json()
    event = dict(services.database.query_one("SELECT * FROM events WHERE type='gate.git.plan_created'"))
    assert event["subject_type"] == "git_plan" and event["subject_id"] == planned["plan_id"]
    assert json.loads(event["payload_json"]) == {"actor_id": principal.id, "plan_digest": planned["plan_digest"]}
    assert URL not in json.dumps(event) and "proxy.example.invalid" not in json.dumps(event)
    assert services.database.query_one("SELECT digest FROM git_import_plans WHERE id=?", (planned["plan_id"],))[0] == planned["plan_digest"]


def test_import_confirmation_digest_owner_and_idempotency_boundaries(services):
    planned = services.imports.plan({"repository_url": URL}, services.context)
    body = {"plan_id": planned["plan_id"], "plan_digest": planned["plan_digest"], "idempotency_key": "git-source-confirm-001", "confirmed": True}
    with pytest.raises(ToolExecutionError):
        services.imports.create({**body, "confirmed": False}, services.context)
    with pytest.raises(ToolExecutionError) as error:
        services.imports.create({**body, "plan_digest": "b" * 64, "idempotency_key": "wrong-plan-digest-001"}, services.context)
    assert error.value.code == "git_plan_conflict"
    created = services.imports.create(body, services.context)
    with pytest.raises(ToolExecutionError) as error:
        services.imports.create({**body, "plan_digest": "b" * 64}, services.context)
    assert error.value.code == "idempotency_conflict"
    with pytest.raises(ToolExecutionError):
        services.imports.status({"import_id": created["import_id"]}, replace(services.context, actor_id="actor-two"))


@pytest.mark.parametrize("failure, expected", [(TimeoutError("secret-value"), "git_import_timeout"), (RuntimeError("secret-value"), "git_import_failed")])
def test_import_timeout_failure_redaction_and_old_deployment_unchanged(services, failure, expected):
    old = services.root / "old-artifact"
    old.mkdir()
    (old / "running.mjs").write_text("old-running-version")
    services.database.execute("INSERT INTO deployments(id,build_id,server_id,status,manifest_json,created_at,updated_at) VALUES('old','old-build','server','success','{}','now','now')")
    before = dict(services.database.query_one("SELECT * FROM deployments WHERE id='old'"))
    planned = services.imports.plan({"repository_url": URL}, services.context)
    task = services.imports.create({"plan_id": planned["plan_id"], "plan_digest": planned["plan_digest"], "idempotency_key": "git-failure-import-001", "confirmed": True}, services.context)
    services.executor.export_error = failure
    services.queue.run()
    current = services.imports.status({"import_id": task["import_id"]}, services.context)
    assert current["status"] == "failed" and current["error_code"] == expected
    assert not services.uploads.list_uploads()
    assert "secret-value" not in json.dumps(current)
    assert dict(services.database.query_one("SELECT * FROM deployments WHERE id='old'")) == before
    assert (old / "running.mjs").read_text() == "old-running-version"


def test_cancel_is_independent_confirmed_and_not_blindly_replayed(services):
    planned = services.imports.plan({"repository_url": URL}, services.context)
    task = services.imports.create({"plan_id": planned["plan_id"], "plan_digest": planned["plan_digest"], "idempotency_key": "git-cancel-import-001", "confirmed": True}, services.context)
    body = {"import_id": task["import_id"], "idempotency_key": "git-cancel-request-001", "confirmed": True}
    with pytest.raises(ToolExecutionError):
        services.imports.cancel({**body, "confirmed": False}, services.context)
    assert services.imports.cancel(body, services.context)["status"] == "cancel_requested"
    services.queue.run()
    assert services.imports.status({"import_id": task["import_id"]}, services.context)["status"] == "cancelled"
    assert not services.executor.exports
    assert not services.uploads.list_uploads()


def test_test_targets_methods_limits_rate_and_scheme_support(services):
    saved = profile(services)
    body = ProxyTest(profile_id=saved["id"], version=1, target_id="github", confirmed=True)
    result = services.imports.test_proxy(body, services.context)
    target, kwargs = services.executor.probes[0]
    assert target == "https://github.com/"
    assert kwargs["method"] == "HEAD" and kwargs["timeout_seconds"] == 5 and kwargs["max_response_bytes"] == 4096
    assert "body" not in result and "headers" not in result
    with pytest.raises(ToolExecutionError) as error:
        services.imports.test_proxy(body, services.context)
    assert error.value.code == "network_test_rate_limited"
    with pytest.raises(ValidationError):
        ProxyTest(profile_id=saved["id"], version=1, target_id="http://169.254.169.254/", confirmed=True)
    with pytest.raises(ToolExecutionError) as error:
        require_proxy_support(services.executor, "npm", "socks5")
    assert error.value.code == "proxy_scheme_unsupported"


def test_settings_and_network_use_permissions_are_independent_and_scoped(services):
    app = FastAPI()
    principal = AuthPrincipal(id="manager", username="manager", role="operator", permissions=("system_settings.manage",))
    auth = SimpleNamespace(authenticate_request=lambda request: principal)
    access = AccessControlStore(services.database)
    register_network_routes(app, network=services.network, imports=services.imports, auth=auth, access=access)
    client = TestClient(app)
    assert client.get("/v1/system-settings/network").status_code == 200
    assert client.post("/v1/projects/git/plan", json={"repository_url": URL}).status_code == 403
    principal = replace(principal, permissions=("operations.manage", "network.use"))
    assert client.get("/v1/system-settings/network").status_code == 403
    assert client.get("/v1/network/options").status_code == 200
    principal = replace(principal, role="admin", auth_type="token", permissions=("*",), scopes=("operations.manage",))
    assert client.get("/v1/system-settings/network").status_code == 403
    assert client.post("/v1/projects/git/plan", json={"repository_url": URL}).status_code == 403


def test_invalid_endpoint_validation_does_not_echo_secret_inputs(services):
    app = FastAPI()
    principal = AuthPrincipal(id="manager", username="manager", role="operator", permissions=("system_settings.manage",))
    auth = SimpleNamespace(authenticate_request=lambda request: principal)
    register_network_routes(app, network=services.network, imports=services.imports, auth=auth, access=AccessControlStore(services.database))
    response = TestClient(app).post("/v1/system-settings/network/profiles", json={"name": "Example", "endpoint": "http://alice:secret-value@proxy.example.invalid:8080"})
    assert response.status_code == 409
    assert "secret-value" not in response.text and "alice" not in response.text and "proxy.example.invalid" not in response.text


def test_confirmed_import_inserts_nine_named_columns_and_queues_once(services):
    planned = services.imports.plan({"repository_url": URL}, services.context)
    body = {"plan_id": planned["plan_id"], "plan_digest": planned["plan_digest"], "idempotency_key": "nine-column-import-001", "confirmed": True}
    created = services.imports.create(body, services.context)
    row = services.database.query_one("SELECT * FROM git_imports WHERE id=?", (created["import_id"],))
    assert len(row.keys()) == 9
    assert row["plan_id"] == planned["plan_id"] and row["actor_id"] == services.context.actor_id
    assert row["status"] == "queued" and row["created_at"] and row["updated_at"]
    assert row["upload_id"] is None and row["error_code"] is None
    assert len(services.queue.jobs) == 1


def test_restart_persists_interruption_and_releases_all_four_coordinator_slots(services):
    planned = services.imports.plan({"repository_url": URL}, services.context)
    body = {"plan_id": planned["plan_id"], "plan_digest": planned["plan_digest"], "confirmed": True}
    created = [services.imports.create({**body, "idempotency_key": f"restart-import-{index:03d}"}, services.context) for index in range(4)]
    for item, status in zip(created, ("queued", "running", "cancel_requested", "running")):
        services.database.execute("UPDATE git_imports SET status=? WHERE id=?", (status, item["import_id"]))
    with pytest.raises(ToolExecutionError) as full:
        services.imports.create({**body, "idempotency_key": "before-restart-full-001"}, services.context)
    assert full.value.code == "git_queue_full"
    restarted = GitImportService(services.delivery, services.network, executor=services.executor)
    assert services.database.query_one("SELECT count(*) FROM git_imports WHERE status IN ('queued','running','cancel_requested')")[0] == 0
    assert services.database.query_one("SELECT count(*) FROM git_imports WHERE status='interrupted'")[0] == 4
    for item in created:
        result = restarted.status({"import_id": item["import_id"]}, services.context)
        assert result["terminal"] and result["status"] == "interrupted"
        assert result["execution_state"] == "unknown" and result["requires_reconciliation"]
        assert not result["execution_terminated"]
        assert result["progress"][-1]["phase"] == "reconcile"
    fresh = restarted.create({**body, "idempotency_key": "after-restart-new-001"}, services.context)
    assert fresh["status"] == "queued"
    before = dict(services.database.query_one("SELECT * FROM git_imports WHERE id=?", (created[0]["import_id"],)))
    restarted.status({"import_id": created[0]["import_id"]}, services.context)
    assert dict(services.database.query_one("SELECT * FROM git_imports WHERE id=?", (created[0]["import_id"],))) == before


def test_lost_handle_status_recovery_is_durable_without_interrupting_live_handles(services):
    planned = services.imports.plan({"repository_url": URL}, services.context)
    created = services.imports.create({"plan_id": planned["plan_id"], "plan_digest": planned["plan_digest"], "idempotency_key": "lost-handle-import-001", "confirmed": True}, services.context)
    assert services.imports.status({"import_id": created["import_id"]}, services.context)["status"] == "queued"
    services.imports._cancels.pop(created["import_id"])
    assert services.imports.status({"import_id": created["import_id"]}, services.context)["status"] == "interrupted"
    assert services.database.query_one("SELECT status FROM git_imports WHERE id=?", (created["import_id"],))[0] == "interrupted"


def test_restart_replay_and_late_callback_never_resubmit_or_report_cancelled(services):
    planned = services.imports.plan({"repository_url": URL}, services.context)
    body = {"plan_id": planned["plan_id"], "plan_digest": planned["plan_digest"], "idempotency_key": "restart-replay-import-001", "confirmed": True}
    created = services.imports.create(body, services.context)
    restarted = GitImportService(services.delivery, services.network, executor=services.executor)
    replay = restarted.create(body, services.context)
    assert replay["import_id"] == created["import_id"] and replay["status"] == "interrupted"
    assert len(services.queue.jobs) == 1
    services.queue.run()  # Callback from the old synthetic coordinator is fenced.
    assert not services.executor.exports and not services.uploads.list_uploads()
    with pytest.raises(ToolExecutionError) as error:
        restarted.cancel({"import_id": created["import_id"], "idempotency_key": "restart-cancel-unknown-001", "confirmed": True}, services.context)
    assert error.value.code == "operation_interrupted"
    assert restarted.status({"import_id": created["import_id"]}, services.context)["execution_state"] == "unknown"
    assert services.database.query_one("SELECT status FROM git_imports WHERE id=?", (created["import_id"],))[0] == "interrupted"
    assert not services.database.query_one("SELECT 1 FROM events WHERE type='gate.git.cancel_requested'")


def test_expired_unused_plan_is_pruned_without_removing_digest_audit(services):
    saved = profile(services)
    planned = services.imports.plan({"repository_url": URL, "git_network": {"mode": "profile", "profile_id": saved["id"], "version": 1}}, services.context)
    with pytest.raises(ToolExecutionError) as protected:
        services.network.delete_profile(saved["id"], 1, "admin")
    assert protected.value.code == "network_profile_in_use"
    services.database.execute("UPDATE git_import_plans SET expires_at='2000-01-01T00:00:00+00:00' WHERE id=?", (planned["plan_id"],))
    assert services.network.delete_profile(saved["id"], 1, "admin")["deleted"]
    assert services.database.query_one("SELECT 1 FROM git_import_plans WHERE id=?", (planned["plan_id"],)) is None
    audit = services.database.query_one("SELECT payload_json FROM events WHERE type='gate.git.plan_created' AND subject_id=?", (planned["plan_id"],))
    assert json.loads(audit[0])["plan_digest"] == planned["plan_digest"]
    assert services.database.query_one("SELECT count(*) FROM network_profile_references WHERE profile_id=?", (saved["id"],))[0] == 0


def test_expired_unused_plan_sweep_is_bounded_and_keeps_live_plans(services):
    saved = profile(services)
    live = services.imports.plan({"repository_url": URL}, services.context)
    with services.database.session() as connection:
        connection.executemany("INSERT INTO git_import_plans VALUES(?,?,?,?,?,?)", [(f"expired-{index:04d}", "other-actor", "a" * 64, "{}", "2000-01-01T00:00:00+00:00", "2000-01-01T00:00:00+00:00") for index in range(101)])
    services.network.references(saved["id"])
    assert services.database.query_one("SELECT count(*) FROM git_import_plans WHERE id LIKE 'expired-%'")[0] == 1
    assert services.database.query_one("SELECT 1 FROM git_import_plans WHERE id=?", (live["plan_id"],))
    services.network.references(saved["id"])
    assert services.database.query_one("SELECT count(*) FROM git_import_plans WHERE id LIKE 'expired-%'")[0] == 0


@pytest.mark.parametrize("status", ["queued", "running", "cancel_requested", "interrupted", "unknown", "success", "failed", "cancelled"])
def test_expired_import_referenced_plan_is_retained_for_provenance(services, status):
    saved = profile(services)
    planned = services.imports.plan({"repository_url": URL}, services.context)
    created = services.imports.create({"plan_id": planned["plan_id"], "plan_digest": planned["plan_digest"], "idempotency_key": "retained-provenance-001", "confirmed": True}, services.context)
    services.database.execute("UPDATE git_imports SET status=? WHERE id=?", (status, created["import_id"]))
    services.database.execute("UPDATE git_import_plans SET expires_at='2000-01-01T00:00:00+00:00' WHERE id=?", (planned["plan_id"],))
    services.network.references(saved["id"])
    row = services.database.query_one("SELECT digest,plan_json FROM git_import_plans WHERE id=?", (planned["plan_id"],))
    assert row["digest"] == planned["plan_digest"] and json.loads(row["plan_json"])["commit_sha"] == SHA


def test_unused_plan_capacity_is_per_actor_and_global_with_expiry_recovery(services):
    other = replace(services.context, actor_id="actor-two")
    with patch("lingshu_gate.git_import_mcp.MAX_UNUSED_PLANS_PER_ACTOR", 2), patch("lingshu_gate.git_import_mcp.MAX_UNUSED_PLANS", 3):
        first = services.imports.plan({"repository_url": URL}, services.context)
        services.imports.plan({"repository_url": URL}, services.context)
        with pytest.raises(ToolExecutionError) as per_actor:
            services.imports.plan({"repository_url": URL}, services.context)
        assert per_actor.value.code == "git_plan_capacity"
        services.imports.plan({"repository_url": URL}, other)
        with pytest.raises(ToolExecutionError) as global_limit:
            services.imports.plan({"repository_url": URL}, other)
        assert global_limit.value.code == "git_plan_capacity"
        services.database.execute("UPDATE git_import_plans SET expires_at='2000-01-01T00:00:00+00:00' WHERE id=?", (first["plan_id"],))
        assert services.imports.plan({"repository_url": URL}, other)["status"] == "ready"
    assert services.database.query_one("SELECT count(*) FROM git_import_plans")[0] == 3


def test_active_and_unknown_imports_protect_profile_after_plan_expiry(services):
    saved = profile(services)
    planned = services.imports.plan({"repository_url": URL, "git_network": {"mode": "profile", "profile_id": saved["id"], "version": 1}}, services.context)
    created = services.imports.create({"plan_id": planned["plan_id"], "plan_digest": planned["plan_digest"], "idempotency_key": "profile-live-import-001", "confirmed": True}, services.context)
    services.database.execute("UPDATE git_import_plans SET expires_at='2000-01-01T00:00:00+00:00' WHERE id=?", (planned["plan_id"],))
    assert [row["resource_type"] for row in services.network.references(saved["id"])] == ["git_import"]
    with pytest.raises(ToolExecutionError):
        services.network.delete_profile(saved["id"], 1, "admin")
    restarted = GitImportService(services.delivery, services.network, executor=services.executor)
    assert restarted.status({"import_id": created["import_id"]}, services.context)["execution_state"] == "unknown"
    assert services.network.references(saved["id"])[0]["resource_id"] == created["import_id"]
    with pytest.raises(ToolExecutionError) as protected:
        services.network.delete_profile(saved["id"], 1, "admin")
    assert protected.value.code == "network_profile_in_use"


def test_successful_import_transfers_guard_to_upload_and_delete_releases_it(services):
    saved = profile(services)
    planned = services.imports.plan({"repository_url": URL, "git_network": {"mode": "profile", "profile_id": saved["id"], "version": 1}}, services.context)
    created = services.imports.create({"plan_id": planned["plan_id"], "plan_digest": planned["plan_digest"], "idempotency_key": "profile-upload-import-001", "confirmed": True}, services.context)
    services.queue.run()
    result = services.imports.status({"import_id": created["import_id"]}, services.context)
    assert result["status"] == "success"
    assert services.database.query_one("SELECT count(*) FROM network_profile_references WHERE resource_type='git_import' AND resource_id=?", (created["import_id"],))[0] == 0
    services.database.execute("UPDATE git_import_plans SET expires_at='2000-01-01T00:00:00+00:00' WHERE id=?", (planned["plan_id"],))
    assert [row["resource_type"] for row in services.network.references(saved["id"])] == ["upload"]
    with pytest.raises(ToolExecutionError):
        services.network.delete_profile(saved["id"], 1, "admin")
    services.uploads.delete_upload(result["upload_id"])
    assert services.database.query_one("SELECT count(*) FROM network_profile_references WHERE resource_type='upload' AND resource_id=?", (result["upload_id"],))[0] == 0
    assert services.network.delete_profile(saved["id"], 1, "admin")["deleted"]


@pytest.mark.parametrize("signal,expected,terminated", [(InterruptedError("uncertain"), "interrupted", False), (SafeExecutionCancelled(), "cancelled", True)])
def test_executor_interruption_requires_evidence_before_reporting_termination(services, signal, expected, terminated):
    saved = profile(services)
    planned = services.imports.plan({"repository_url": URL, "git_network": {"mode": "profile", "profile_id": saved["id"], "version": 1}}, services.context)
    created = services.imports.create({"plan_id": planned["plan_id"], "plan_digest": planned["plan_digest"], "idempotency_key": "executor-outcome-import-001", "confirmed": True}, services.context)
    services.executor.export_error = signal
    services.queue.run()
    result = services.imports.status({"import_id": created["import_id"]}, services.context)
    assert result["status"] == expected and result["execution_terminated"] is terminated
    assert result["requires_reconciliation"] is (not terminated)
    assert services.database.query_one("SELECT count(*) FROM git_imports WHERE status IN ('queued','running','cancel_requested')")[0] == 0
    references = services.network.references(saved["id"])
    assert any(row["resource_type"] == "git_import" for row in references) is (not terminated)


def test_release_update_settings_pin_existing_proxy_profile_and_check_release(services):
    from lingshu_gate.release_updates import ReleaseUpdateService

    profile = services.network.save_profile(
        ProfileWrite(name="GitHub egress", endpoint="http://proxy.example.invalid:8080"),
        "actor-one",
    )
    updates = ReleaseUpdateService(services.database, services.network, "0.5.10", services.audit)
    saved = updates.save(
        expected_revision=0,
        proxy_profile_id=profile["id"],
        proxy_profile_version=profile["version"],
        actor_id="actor-one",
    )
    assert saved["proxy_profile"] == {
        "id": profile["id"], "version": profile["version"], "name": "GitHub egress", "enabled": True,
    }
    with pytest.raises(ToolExecutionError, match="Referenced"):
        services.network.delete_profile(profile["id"], profile["version"], "actor-one")

    payload = {"tag_name": "v0.5.11", "html_url": "https://github.com/zhigege666/Lingshu-Gate/releases/tag/v0.5.11"}
    def reply(request):
        assert request.url.path.endswith("/releases/latest")
        return httpx2.Response(200, stream=httpx2.ByteStream(json.dumps(payload).encode()))

    client = httpx2.Client(transport=httpx2.MockTransport(reply))
    with patch("lingshu_gate.release_updates.httpx2.Client", return_value=client) as build:
        result = updates.check()
    assert result["update_available"] is True
    assert result["latest_version"] == "0.5.11"
    assert result["release_url"] == payload["html_url"]
    assert result["proxy"] == "configured"
    options = build.call_args.kwargs
    assert str(options["proxy"].url) == "http://proxy.example.invalid:8080"
    assert options["trust_env"] is False
    assert options["follow_redirects"] is False
    assert options["timeout"] == 12


def test_release_update_proxy_rejects_disabled_or_unsupported_profile(services):
    from lingshu_gate.release_updates import ReleaseUpdateService

    updates = ReleaseUpdateService(services.database, services.network, "0.5.10", services.audit)
    profile = services.network.save_profile(
        ProfileWrite(name="SOCKS proxy", endpoint="socks5://proxy.example.invalid:1080"),
        "actor-one",
    )
    with pytest.raises(ValueError, match="HTTP and HTTPS"):
        updates.save(
            expected_revision=0,
            proxy_profile_id=profile["id"],
            proxy_profile_version=profile["version"],
            actor_id="actor-one",
        )
    disabled = services.network.save_profile(
        ProfileWrite(name="Disabled proxy", endpoint="http://proxy.example.invalid:8080", enabled=False),
        "actor-one",
    )
    with pytest.raises(ToolExecutionError, match="disabled"):
        updates.save(
            expected_revision=0,
            proxy_profile_id=disabled["id"],
            proxy_profile_version=disabled["version"],
            actor_id="actor-one",
        )


def test_release_update_settings_compare_and_swap_and_direct_mode(services):
    from lingshu_gate.release_updates import ReleaseUpdateService

    updates = ReleaseUpdateService(services.database, services.network, "0.5.10", services.audit)
    assert updates.settings()["proxy_profile"] is None
    saved = updates.save(expected_revision=0, proxy_profile_id=None, proxy_profile_version=None, actor_id="actor-one")
    assert saved["revision"] == 1
    with pytest.raises(ToolExecutionError, match="changed"):
        updates.save(expected_revision=0, proxy_profile_id=None, proxy_profile_version=None, actor_id="actor-one")



def test_release_update_semver_comparison_handles_prereleases():
    from lingshu_gate.release_updates import _is_newer

    assert _is_newer("0.5.11", "0.5.10")
    assert _is_newer("0.5.11", "0.5.11-rc.1")
    assert _is_newer("0.5.11-rc.2", "0.5.11-rc.1")
    assert not _is_newer("0.5.11-rc.1", "0.5.11")
    assert not _is_newer("0.5.10", "0.5.11")
    with pytest.raises(ValueError):
        _is_newer("0.5", "0.5.10")

@pytest.mark.parametrize("status,body,expected", [
    (200, b'{"tag_name":"v0.5.11","html_url":"https://github.com/zhigege666/Lingshu-Gate/releases/tag/../../settings"}', ""),
    (302, b"", "github_release_check_failed"),
    (200, b"[" * 4096, "github_release_check_failed"),
    (200, b"X" * (1024 * 1024 + 1), "update_response_too_large"),
], ids=["invalid-link", "redirect", "deep-json", "too-large"])
def test_release_update_bounds_remote_response(services, status, body, expected):
    from lingshu_gate.release_updates import ReleaseUpdateService

    updates = ReleaseUpdateService(services.database, services.network, "0.5.10", services.audit)
    def reply(request):
        return httpx2.Response(status, headers={"Location": "https://example.invalid"}, stream=httpx2.ByteStream(body))
    client = httpx2.Client(transport=httpx2.MockTransport(reply))
    with patch("lingshu_gate.release_updates.httpx2.Client", return_value=client):
        if expected:
            with pytest.raises(ToolExecutionError) as exc:
                updates.check()
            assert exc.value.code == expected
        else:
            assert updates.check()["release_url"] == ""


def test_release_update_proxy_connect_uses_pinned_credentials_despite_no_proxy(services, monkeypatch):
    import base64
    import threading
    from http.server import BaseHTTPRequestHandler, HTTPServer

    from lingshu_gate.release_updates import ReleaseUpdateService

    requests = []
    class ProxyHandler(BaseHTTPRequestHandler):
        def do_CONNECT(self):
            requests.append((self.path, self.headers.get("Proxy-Authorization")))
            self.send_error(407, "upstream-private-error")
        def log_message(self, *args):
            pass

    monkeypatch.setenv("NO_PROXY", "*")
    monkeypatch.setenv("no_proxy", "*")
    with HTTPServer(("127.0.0.1", 0), ProxyHandler) as server:
        server.timeout = 3
        services.credentials.save_credential(name="Proxy login", value="demo:test:password", credential_id="proxy-credential")
        profile = services.network.save_profile(ProfileWrite(name="Proxy", endpoint=f"http://127.0.0.1:{server.server_port}",
                                                             credential_ref="proxy-credential"), "actor-one")
        updates = ReleaseUpdateService(services.database, services.network, "0.5.10", services.audit)
        updates.save(expected_revision=0, proxy_profile_id=profile["id"], proxy_profile_version=1, actor_id="actor-one")
        thread = threading.Thread(target=server.handle_request)
        thread.start()
        try:
            with pytest.raises(ToolExecutionError) as exc:
                updates.check()
        finally:
            thread.join()
        assert exc.value.code == "github_release_check_failed"
        assert "upstream-private-error" not in str(exc.value.to_payload())
        assert "test:password" not in str(exc.value.to_payload())
        assert requests == [("api.github.com:443", "Basic " + base64.b64encode(b"demo:test:password").decode())]
        services.credentials.save_credential(name="Proxy login", value="new-password", credential_id="proxy-credential")
        with pytest.raises(ToolExecutionError) as exc:
            updates.check()
        assert exc.value.code == "update_proxy_credential_changed"


def test_release_update_routes_require_settings_management(services):
    from lingshu_gate.interfaces.control_api.release_update_routes import register_release_update_routes
    from lingshu_gate.release_updates import ReleaseUpdateService

    app = FastAPI()
    service = ReleaseUpdateService(services.database, services.network, "0.5.10", services.audit)
    principal = AuthPrincipal(id="manager", username="manager", role="operator", permissions=("network.use",))
    register_release_update_routes(app, service=service, auth=SimpleNamespace(authenticate_request=lambda request: principal),
                                   access=AccessControlStore(services.database))
    client = TestClient(app)
    url = "/v1/system-settings/updates"
    for actor in (principal, replace(principal, role="admin", auth_type="token", permissions=("*",), scopes=("network.use",))):
        principal = actor
        assert client.get(url).status_code == 403
        assert client.put(url, json={"expected_revision": 0}).status_code == 403
        assert client.post(url + "/check").status_code == 403
    principal = replace(principal, role="operator", auth_type="session", permissions=("system_settings.manage",))
    assert client.get(url).json()["revision"] == 0
    assert client.put(url, json={"expected_revision": 0}).json()["revision"] == 1
    with patch.object(service, "check", return_value={"proxy": "direct"}) as check:
        assert client.post(url + "/check").json() == {"proxy": "direct"}
        check.assert_called_once_with("manager")


@pytest.fixture
def updater(services, monkeypatch):
    from lingshu_gate.container_updates import ContainerUpdates
    from lingshu_gate.release_updates import ReleaseUpdateService

    monkeypatch.setattr("lingshu_gate.container_updates._in_container", lambda: True)
    monkeypatch.setenv("LINGSHU_GATE_UPDATE_CONTAINER", "gate.test-1")
    monkeypatch.setattr("lingshu_gate.container_updates.secret_file", lambda _: "synthetic-private-token")
    return ContainerUpdates(ReleaseUpdateService(services.database, services.network, "1.0.0", services.audit))


def test_container_update_rechecks_release_and_sends_only_the_fixed_target(updater):
    calls = []

    def reply(request):
        calls.append(request)
        if request.method == "GET":
            assert request.url.host == "api.github.com"
            assert "authorization" not in request.headers
            payload = {"tag_name": "v1.0.1", "immutable": True, "body": _MIRROR_NOTE}
            return httpx2.Response(200, stream=httpx2.ByteStream(json.dumps(payload).encode()))
        assert request.method == "POST"
        assert request.url.host == "gate-updater" and request.url.port == 8080
        assert request.url.path == "/v1/update"
        assert dict(request.url.params) == {"container": r"^gate\.test\-1$", "image": "exampleteam/lingshu-gate:latest", "async": "true"}
        assert request.headers["authorization"] == "Bearer synthetic-private-token"
        return httpx2.Response(202)

    client = httpx2.Client
    with patch("lingshu_gate.container_updates.httpx2.Client", side_effect=lambda **kw: client(
            **kw, transport=httpx2.MockTransport(reply))) as build:
        with pytest.raises(ToolExecutionError, match="changed"):
            updater.apply(0, "1.0.2", "admin")
        updater.apply(0, "1.0.1", "admin")
        assert build.call_args.kwargs == {"trust_env": False, "follow_redirects": False, "timeout": 5}
        with pytest.raises(ToolExecutionError, match="already requested"):
            updater.apply(0, "1.0.1", "admin")
    assert [req.method for req in calls] == ["GET", "GET", "POST"]
    view = updater.view(True)
    assert view["container_update"]["pending_version"] == "1.0.1"
    assert "synthetic-private-token" not in repr(view)


_MIRROR_NOTE = "Notes\n\nDocker Hub mirror: `docker.io/exampleteam/lingshu-gate:1.0.1`\n"
_RELEASE = {"latest_version": "1.0.1", "update_available": True, "release_notes": _MIRROR_NOTE}


@pytest.mark.parametrize("payload", [
    {"tag_name": "v1.0.1", "immutable": True, "body": ""},
    {"tag_name": "v1.0.1", "immutable": True, "body": _MIRROR_NOTE * 2},
    {"tag_name": "v1.0.1", "immutable": True, "body": _MIRROR_NOTE.replace("1.0.1", "1.0.2")},
    {"tag_name": "v1.0.1", "immutable": False},
    {"tag_name": "v1.0.1", "immutable": True, "draft": True},
    {"tag_name": "v1.0.1", "immutable": True, "prerelease": True},
    {"tag_name": "v1.0.1-rc.1", "immutable": True},
    {"tag_name": "v1.0.0", "immutable": True},
    {"tag_name": "v0.9.9", "immutable": True},
])
def test_container_update_refuses_unverified_or_non_newer_releases(updater, payload):
    def reply(request):
        return httpx2.Response(200, stream=httpx2.ByteStream(json.dumps(payload).encode()))
    client = httpx2.Client(transport=httpx2.MockTransport(reply))
    with patch("lingshu_gate.release_updates.httpx2.Client", return_value=client), patch.object(updater, "_send") as send:
        with pytest.raises(ToolExecutionError):
            updater.apply(0, payload["tag_name"][1:], "admin")
        send.assert_not_called()


def test_container_update_requires_a_durable_audit_before_writing_or_sending(services, updater):
    with patch.object(services.audit, "emit_event", side_effect=RuntimeError("audit failed")), \
            patch.object(updater.releases, "check", return_value=_RELEASE), \
            patch.object(updater, "_send") as send:
        with pytest.raises(RuntimeError, match="audit failed"):
            updater.set_automatic(0, True, "admin")
        view = updater.view(True)
        assert view["revision"] == 0 and not view["container_update"]["automatic"]
        with pytest.raises(RuntimeError, match="audit failed"):
            updater.apply(0, "1.0.1", "admin")
        send.assert_not_called()


def test_automatic_container_update_is_opt_in_persisted_and_cancellable(services, updater):
    from lingshu_gate.container_updates import ContainerUpdates

    service = updater.releases
    profile = services.network.save_profile(ProfileWrite(name="Egress", endpoint="http://proxy.example.invalid:8080"), "admin")
    service.save(expected_revision=0, proxy_profile_id=profile["id"], proxy_profile_version=profile["version"], actor_id="admin")
    assert updater.view(True)["container_update"]["automatic"] is False
    updater.set_automatic(1, True, "admin")
    with pytest.raises(ToolExecutionError, match="changed"):
        updater.set_automatic(1, False, "admin")
    after_restart = ContainerUpdates(service)
    settings = after_restart.view(True)
    assert settings["revision"] == 2 and settings["proxy_profile"]["id"] == profile["id"]
    assert settings["container_update"]["automatic"] and settings["container_update"]["next_check_at"] > 0
    with patch.object(service, "check", return_value=_RELEASE) as check, \
            patch.object(after_restart, "_send") as send:
        after_restart.tick()
        check.assert_not_called()
        services.database.execute("UPDATE release_update_settings SET next_check_at=1")
        after_restart.tick()
        after_restart.tick()
        check.assert_called_once_with(None, for_update=True)
        send.assert_called_once_with("1.0.1", "exampleteam/lingshu-gate:latest")
        services.database.execute("UPDATE release_update_settings SET next_check_at=1")

        def cancel(*args, **kwargs):
            after_restart.set_automatic(2, False, "admin")
            return _RELEASE

        check.side_effect = cancel
        with pytest.raises(ToolExecutionError, match="changed"):
            after_restart.tick()
        assert not updater.view(True)["container_update"]["automatic"]
        after_restart.tick()
        send.assert_called_once()


@pytest.mark.parametrize("name", ["", "bad,name", ".*", "^gate$", "gate/other"])
def test_container_update_requires_a_single_host_configured_target(updater, name):
    updater.container = name
    with pytest.raises(ToolExecutionError, match="not configured"):
        updater.set_automatic(0, True, "admin")
    with pytest.raises(ToolExecutionError, match="not configured"):
        updater.apply(0, "1.0.1", "admin")


@pytest.mark.parametrize("status", [200, 301, 401, 429, 503, None])
def test_container_update_never_reports_a_rejection_or_timeout_as_success(updater, status):
    def reply(request):
        if status is None:
            raise httpx2.ReadTimeout("synthetic-private-token")
        return httpx2.Response(status, text="synthetic-private-token")
    client = httpx2.Client(transport=httpx2.MockTransport(reply))
    with patch("lingshu_gate.container_updates.httpx2.Client", return_value=client), pytest.raises(ToolExecutionError) as exc:
        updater._send("1.0.1", "exampleteam/lingshu-gate:latest")
    assert exc.value.code == ("update_outcome_unknown" if status is None else "update_rejected")
    assert "synthetic-private-token" not in repr(exc.value.to_payload())
    assert bool(updater.view(True)["container_update"]["pending_version"]) == (status is None)


def test_container_update_requires_same_origin_admin_session_and_confirmation(services, updater):
    from lingshu_gate.interfaces.control_api.release_update_routes import register_release_update_routes

    app = FastAPI()
    admin = AuthPrincipal(id="admin", username="admin", role="admin", roles=("admin",), permissions=("*",))
    actor = admin
    auth = SimpleNamespace(enabled=True, authenticate_request=lambda request: actor)
    controls = register_release_update_routes(app, service=updater.releases, auth=auth, access=AccessControlStore(services.database))
    client = TestClient(app)
    url = "/v1/system-settings/updates"
    origin = {"origin": "http://testserver"}
    apply = {"expected_revision": 0, "expected_version": "1.0.1", "confirmed": True}
    auto = {"expected_revision": 0, "enabled": True, "confirmed": True}
    for actor in (replace(admin, auth_type="token"), replace(admin, role="operator", roles=("operator",)),
                  replace(admin, must_change_password=True)):
        assert client.post(url + "/apply", json=apply, headers=origin).status_code == 403
        assert client.put(url + "/automatic", json=auto, headers=origin).status_code == 403
    actor = admin
    for headers in ({}, {"origin": "https://other.invalid"}, {**origin, "authorization": "Bearer synthetic"}):
        assert client.post(url + "/apply", json=apply, headers=headers).status_code == 403
    assert client.post(url + "/apply", json={**apply, "confirmed": False}, headers=origin).status_code == 400
    assert client.post(url + "/apply", json={**apply, "image": "other"}, headers=origin).status_code == 422
    assert client.put(url + "/automatic", json={**auto, "confirmed": False}, headers=origin).status_code == 400
    with patch.object(controls, "apply") as send:
        result = client.post(url + "/apply", json=apply, headers=origin)
        assert result.status_code == 202 and result.json() == {"target_version": "1.0.1"}
        send.assert_called_once_with(0, "1.0.1", "admin")
    assert client.put(url + "/automatic", json=auto, headers=origin).json()["container_update"]["automatic"]
    controls.container = ""
    assert not client.put(url + "/automatic", json={**auto, "expected_revision": 1, "enabled": False},
                          headers=origin).json()["container_update"]["automatic"]
