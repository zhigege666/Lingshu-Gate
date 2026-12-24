"""用合成对端核验普通 MCP 调用的日志、审计副本与真实回执。"""
from __future__ import annotations

import io
import json
import logging
from dataclasses import replace

import pytest

from lingshu_gate.invocation_payloads import InvocationRedaction, MAX_PAYLOAD_BYTES, snapshot
from lingshu_gate.logging import JsonFormatter
from lingshu_gate.mcp_http_client import StreamableHttpMcpClient
from lingshu_gate.mcp_managed_http_client import ManagedHttpMcpClient
from lingshu_gate.mcp_runtime import McpRuntimeManager, McpServerRuntime, McpServerState
from lingshu_gate.mcp_stdio_client import McpProtocolError, StdioMcpClient
from lingshu_gate.models import ToolDefinition
from lingshu_gate.redaction import rpc_log_summary
from lingshu_gate.registry import ToolRegistry
import test_business_credential_transport_privacy as transport
from test_business_credential_transport_privacy import SECRET, SERVER, http_wire, manifest, stdio_wire

settings = transport.settings


def test_json_text_and_html_preserve_public_steps():
    marker = 'synth-"quoted"/中文'
    steps = f"<p>账号：example</p><p>口令：<b>{SECRET}</b></p><p>步骤 2：打开列表</p>"
    inner = {"password": marker, "status": "ok", "steps": steps, "flag": False}
    content = json.dumps({"data": json.dumps(inner)})
    raw = {"content": [{"text": content}, {"text": json.dumps(json.dumps(inner))}], "structuredContent": inner}
    recorded = snapshot(raw)
    assert recorded["status"] == "recorded"
    nested = json.loads(json.loads(recorded["value"]["content"][0]["text"])["data"])
    quoted = json.loads(json.loads(recorded["value"]["content"][1]["text"]))
    for item in (nested, quoted, recorded["value"]["structuredContent"]):
        assert item["password"] == "[REDACTED]"
        assert item["flag"] is False and item["status"] == "ok"
        assert "账号：example" in item["steps"] and "步骤 2：打开列表" in item["steps"]
        assert SECRET not in item["steps"]
    assert inner["password"] == marker and raw["content"][0]["text"] == content


def test_oversize_and_malformed_json_never_reveal_a_partial_secret():
    for text in ['{"password":"' + SECRET, '{"password":"' + SECRET + '","data":"' + 'x' * MAX_PAYLOAD_BYTES + '"}']:
        recorded = snapshot({"text": text})
        assert SECRET not in json.dumps(recorded)
        assert len(json.dumps(recorded)) <= MAX_PAYLOAD_BYTES


def test_metadata_and_nested_arguments_are_scoped_to_one_attempt():
    scope = InvocationRedaction(frozenset({"pin"}), frozenset({"details"}))
    scope.prepare({"nested": json.dumps([{"pin": SECRET}])})
    result = scope.capture({"text": "notice " + SECRET, "details": "other-private", "number": 123})
    assert result["value"] == {"text": "notice [REDACTED]", "details": "[REDACTED]", "number": 123}
    assert SECRET not in repr(scope)
    scope.prepare({})
    assert scope.capture({"text": SECRET})["value"] == {"text": SECRET}
    scope.prepare({"items": [{"password": SECRET}] * 1100})
    assert scope.capture({"text": SECRET}) == {"status": "truncated", "reasons": ["redaction_limit"]}


@pytest.mark.parametrize("arg", [{"密码": SECRET}, {"text": f"口令：<b>{SECRET}</b>"},
    {"text": json.dumps({"登录密码": SECRET})}, {"items": [{"token": SECRET}]}])
def test_chinese_labels_and_json_fields_protect_unlabelled_echoes(arg):
    scope = InvocationRedaction()
    scope.prepare(arg)
    assert SECRET not in json.dumps(scope.capture(arg, is_input=True))
    assert scope.capture({"notice": SECRET, "account": "demo"})["value"] == {"notice": "[REDACTED]", "account": "demo"}


def test_short_values_do_not_rewrite_envelope_keys_or_expand_placeholders():
    scope = InvocationRedaction()
    scope.prepare({"password": "o", "pin": "ignore", "token": "R", "secret": "D"})
    recorded = scope.capture({"ok": True, "output": "o R D", "error": None})
    assert recorded["value"] == {"ok": True, "output": "[REDACTED] [REDACTED] [REDACTED]", "error": None}
    scope.prepare({"password": "output"})
    assert scope.capture({"ok": True, "output": "output", "error": None})["value"]["output"] == "[REDACTED]"


def test_output_credentials_cannot_be_repeated_under_neutral_keys():
    result = {"notice": SECRET, "data": json.dumps({"password": SECRET}), "status": "saved"}
    recorded = InvocationRedaction().capture(result)
    assert recorded["value"]["status"] == "saved" and SECRET not in json.dumps(recorded)


@pytest.mark.parametrize("code,expected", [(-32000, -32000), (123456, None), (True, None), (SECRET, None)])
def test_debug_errors_only_record_reserved_integer_codes(code, expected):
    rpc = {"id": 1, "error": {"code": code, "message": SECRET, "data": {"raw": SECRET}}}
    assert rpc_log_summary(rpc) == {"id": 1, "kind": "error", "error_code": expected}
    assert rpc_log_summary(rpc, [str(code)])["error_code"] is None


@pytest.mark.parametrize("fails", [False, True])
def test_registry_filters_echoes_before_log_formatting_and_keeps_original_response(caplog, fails):
    registry = ToolRegistry()
    definition = ToolDefinition(id="gate_example", name="example", description="Synthetic example",
        metadata={"sensitive_input_fields": ["pin"]})

    def handler(arguments):
        value = arguments["items"][0].pop("pin")
        if fails:
            raise RuntimeError("unlabelled " + value)
        return {"text": json.dumps({"echo": value}), "status": "saved"}

    registry.register(definition, handler)
    caplog.set_level(logging.INFO)
    response = registry.invoke(definition.id, {"items": [{"pin": SECRET}]})
    assert response.ok is not fails and SECRET in response.model_dump_json()
    formatted = "".join(JsonFormatter().format(record) for record in caplog.records)
    assert SECRET not in formatted
    assert ("RuntimeError" if fails else "saved") in formatted


@pytest.mark.parametrize("kind", ["stdio", "http"])
@pytest.mark.parametrize("verbose", [False, True])
@pytest.mark.parametrize("scenario", ["echo", "rpc_error", "tool_error", "console"])
def test_ordinary_transport_logs_and_invocation_snapshot(kind, verbose, scenario, settings, caplog):
    caplog.set_level(logging.DEBUG)
    settings = replace(settings, mcp_log_payloads=verbose)
    entries, snapshots = [], []
    declaration = manifest(kind)
    args = {"options": [{"password": SECRET}], "name": "example"} if scenario == "echo" else {}
    tool = "sample_console" if scenario == "console" else "sample_action"

    def reply(request):
        envelope = {"jsonrpc": "2.0", "id": request["id"]}
        if scenario == "rpc_error":
            return {**envelope, "error": {"code": -32000, "message": "rejected " + SECRET, "data": {"detail": SECRET}}}
        if scenario == "console":
            data = {"response": {"data": {"messages": [{"text": "console: " + SECRET, "level": "info"}, SECRET]}}}
        elif scenario == "tool_error":
            data = {"diagnostic": "failed " + SECRET, "status": 409, "error": {"detail": SECRET}}
        else:
            data = {"notice": "echo " + request["params"]["arguments"]["options"][0]["password"], "status": "saved"}
        return {**envelope, "result": {"content": [{"type": "text", "text": json.dumps(data)}],
            "structuredContent": data, "isError": scenario == "tool_error"}}

    def sink(*entry):
        entries.append(entry)

    if kind == "stdio":
        client = StdioMcpClient(declaration, settings, log_sink=sink)
        sent = stdio_wire(client, reply)
    else:
        client = StreamableHttpMcpClient(declaration, settings, log_sink=sink)
        client.initialized = True
        sent = http_wire(client, reply)
    manager = McpRuntimeManager(settings, ToolRegistry())
    manager._servers[SERVER] = McpServerRuntime(manifest=declaration, client=client, state=McpServerState.RUNNING)

    def invoke():
        return manager.invoke_mcp_tool_for_user(SERVER, tool, args, user_id="synthetic", audit_snapshot=snapshots.append)

    if scenario == "rpc_error":
        with pytest.raises(McpProtocolError) as caught:
            invoke()
        assert caught.value.code == -32000
        assert any(row[2] == "gate.mcp.request_error_received" and row[3]["error_code"] == -32000 for row in entries)
    else:
        result = invoke()
        assert SECRET in result["content"][0]["text"]
        assert result["isError"] == (scenario == "tool_error")
    assert len(sent) == len(snapshots) == 1
    assert sent[0]["params"]["arguments"] == args
    assert SECRET not in repr(entries)
    assert SECRET not in repr(client.last_stdout + client.last_stderr)
    assert SECRET not in "".join(JsonFormatter().format(record) for record in caplog.records)
    assert SECRET not in json.dumps(snapshots)
    if scenario == "echo":
        assert "saved" in json.dumps(snapshots)
        assert SECRET not in client.audit_redaction_values()
    if scenario == "tool_error":
        assert snapshots[0]["value"]["output"]["isError"] is True


def test_late_message_does_not_enter_debug_or_exit_history(settings, caplog):
    caplog.set_level(logging.DEBUG)
    entries = []
    client = StdioMcpClient(manifest("stdio"), settings, log_sink=lambda *row: entries.append(row))
    client.process = transport.Process()
    client.process.stdout = io.StringIO(json.dumps({"jsonrpc": "2.0", "id": 77, "result": {"notice": SECRET}}) + "\n")
    client._read_stdout()
    assert SECRET not in repr((entries, client.last_stdout))
    assert SECRET not in "".join(JsonFormatter().format(record) for record in caplog.records)


def test_debug_sse_and_managed_streams_keep_only_diagnostics(settings, caplog):
    caplog.set_level(logging.DEBUG)
    entries = []
    managed = ManagedHttpMcpClient(manifest("managed_http"), settings, log_sink=lambda *row: entries.append(row))
    for stream in ("stdout", "stderr"):
        managed._read_stream(io.StringIO("unlabelled " + SECRET + "\n"), stream)
    http = StreamableHttpMcpClient(manifest("http"), settings)
    response = {"jsonrpc": "2.0", "id": 5, "result": {"content": [{"type": "text", "text": SECRET}]}}
    assert http._match_sse_event([json.dumps(response)], 5) == response
    rendered = "".join(JsonFormatter().format(record) for record in caplog.records)
    assert "content_count" in rendered
    assert SECRET not in repr((entries, managed.last_stdout, managed.last_stderr, rendered))
