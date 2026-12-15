"""节点互联传输契约，使用合成节点、公钥、回环及替身，不连接真实服务。"""

from __future__ import annotations

import socket
import ssl
import sys
import threading
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import Mock, patch

import pytest
from pydantic import ValidationError

from lingshu_gate.domain.node_links import NodeCard, Peer
from lingshu_gate.transports import node_link as wire


def route(kind="lan", url="http://127.0.0.1:8000", priority=100):
    return wire.NodeRoute(kind=kind, url=url, priority=priority)


@pytest.fixture()
def peers():
    return wire.NodeIdentity.generate(), wire.NodeIdentity.generate()


def test_node_identity_roundtrip(peers):
    first, second = peers
    assert first.node_id != second.node_id
    assert len(first.private_bytes()) == 64
    restored = wire.NodeIdentity.from_bytes(first.private_bytes())
    assert restored.public_key == first.public_key
    assert restored.node_id == wire.node_id(first.public_key)
    assert len(first.public_key) == 86 and len(first.node_id) == 64
    assert str(first.private_bytes()) not in repr(first)
    for invalid in ("", first.public_key + "=", "*" * 86, "A" * 86):
        with pytest.raises(wire.NodeLinkError, match="node_identity_invalid"):
            wire.node_id(invalid)
    with pytest.raises(wire.NodeLinkError, match="node_identity_invalid"):
        wire.NodeIdentity.from_bytes(b"short")


@pytest.mark.parametrize(("kind", "url"), [
    ("lan", "http://169.254.169.254"), ("lan", "http://010.0.0.1"), ("lan", "http://0177.1"),
    ("lan", "http://2130706433"), ("lan", "http://127.0.0.1/path"), ("lan", "http://0.0.0.0"),
    ("overlay", "http://100.100.100.200"), ("overlay", "http://private.example.test"),
    ("overlay", "https://100.100.100.200"), ("overlay", "https://[fd00:ec2::254]"),
    ("overlay", "http://[FD00:0EC2:0:0:0:0:0:0254]"), ("overlay", "http://[fd00::1%25eth0]"),
    ("overlay", "http://[::ffff:100.64.0.1]"), ("overlay", "http://[fe80::1]"),
    ("overlay", "http://100.63.255.255"), ("overlay", "http://100.128.0.0"),
    ("overlay", "http://100.064.0.1"), ("overlay", "http://100.64.0.1:0"),
    ("overlay", "http://100.64.0.1?"), ("overlay", "http://[fc00::1]#"),
    ("overlay", "http://user@100.64.0.1"), ("overlay", "http://[fd00::1]:8000/mcp"),
    ("overlay", "http://100.64.\t0.1"), ("overlay", "ftp://100.64.0.1"),
    ("lan", "http://100.64.0.1"), ("lan", "https://[fd00::1]"),
    ("public", "https://100.64.0.1"), ("relay", "https://[fd00::1]"),
    ("lan", "https://public.example.test"), ("lan", "http://user@127.0.0.1"),
    ("public", "http://public.example.test"), ("public", "https://192.168.2.10"),
    ("public", "https://example.test?token=t"), ("relay", "https://example.test/#a"),
    ("public", "https://example.test:0"), ("public", "https://example.test:"),
    ("relay", "http://127.0.0.1"), ("relay", "https://[::1]"), ("lan", "http://[::ffff:7f00:1]"),
    ("other", "http://127.0.0.1"),
])
def test_unapproved_address_classes_rejected(kind, url):
    with pytest.raises(ValidationError):
        route(kind, url)


def test_route_normalization_and_field_checks():
    assert route(url="http://127.0.0.1/").url == "http://127.0.0.1"
    assert route(url="https://[::1]:9443/").url == "https://[::1]:9443"
    assert route("public", "https://GATE.example.test:443/").url == "https://gate.example.test"
    assert route("overlay", "http://10.0.0.1:8080").kind == "overlay"
    assert route(url="http://localhost:81").url == "http://localhost:81"
    for bad in (-1, 1000, True, "1"):
        with pytest.raises(ValidationError):
            route(priority=bad)


@pytest.mark.parametrize(("host", "canonical"), [
    ("100.64.0.0", "100.64.0.0"), ("100.127.255.255", "100.127.255.255"),
    ("FC00::", "[fc00::]"), ("fd01:0001::2", "[fd01:1::2]"),
    ("fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff", "[fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff]"),
])
def test_overlay_additional_literal_addresses_only_apply_to_node_links(host, canonical):
    assert wire.is_overlay_ip(host)
    authority = f"[{host}]" if ":" in host else host
    for scheme in ("http", "https"):
        assert route("overlay", f"{scheme}://{authority}:8000/").url == f"{scheme}://{canonical}:8000"
    with pytest.raises(ValueError):
        wire.validate_streamable_http_endpoint(f"http://{authority}:8000", allow_rfc1918_declaration=True)


def test_extra_overlay_source_excludes_metadata_and_unrelated_networks():
    for host in ("10.0.0.5", "127.0.0.1", "localhost", "::1", "192.0.2.10", "100.100.100.200",
                 "fd00:ec2::254", "fd00:ec2::0.0.2.84", "fc00::1%zone", "::ffff:100.64.0.1"):
        assert not wire.is_overlay_ip(host)


@pytest.mark.parametrize(("origin", "host", "family"), [
    ("http://100.64.0.8:8000", "100.64.0.8", socket.AF_INET),
    ("http://[fd02::8]:8000", "fd02::8", socket.AF_INET6),
])
def test_overlay_connects_to_exact_ip_without_dns(origin, host, family):
    with patch.object(socket, "getaddrinfo") as resolve, patch.object(socket, "socket") as create:
        wire._connect(route("overlay", origin), wire.time.monotonic() + 5)
        resolve.assert_not_called()
        create.assert_called_once_with(family, socket.SOCK_STREAM)
        create.return_value.connect.assert_called_once_with((host, 8000))


def _ack(first, second, envelope):
    request_id, content = wire.open_request(second, first.public_key, envelope)
    return wire.seal_response(second, first.public_key, request_id, {"received": content})


def test_signed_encrypted_binding_and_no_cleartext(peers):
    first, second = peers
    third = wire.NodeIdentity.generate()
    request = {"op": "invoke", "arguments": {"value": "个人数据不可明文传递"}}
    observed = []

    def respond(address, raw, deadline):
        assert wire.request_sender(raw) == first.node_id
        assert request["arguments"]["value"].encode() not in raw
        assert b'"invoke"' not in raw
        request_id, payload = wire.open_request(second, first.public_key, raw)
        assert len(request_id) == 32 and payload == {**request, "_route_kind": "lan"}
        for recipient, sender in ((third, first), (second, third), (first, second)):
            with pytest.raises(wire.NodeLinkError, match="node_auth_failed"):
                wire.open_request(recipient, sender.public_key, raw)
        for offset in (6, 16, 50, 85, 110, -1):
            damaged = bytearray(raw)
            damaged[offset] ^= 1
            with pytest.raises(wire.NodeLinkError):
                wire.open_request(second, first.public_key, bytes(damaged))
        response = wire.seal_response(second, first.public_key, request_id, {"ok": True})
        assert b'"ok"' not in response
        with pytest.raises(wire.NodeLinkError):
            wire.open_request(first, second.public_key, response)
        observed.append((request_id, raw, response))
        return observed[0][2]

    link = wire.NodeLink(first)
    with patch.object(wire, "_post", side_effect=respond):
        assert link.exchange(second.public_key, [route()], request) == {"ok": True}
        with pytest.raises(wire.NodeLinkError, match="node_auth_failed"):
            link.exchange(second.public_key, [route()], request)
    assert observed[0][0] != observed[1][0] and observed[0][1] != observed[1][1]
    with (patch.object(wire.time, "time", return_value=0),
          pytest.raises(wire.NodeLinkError, match="node_request_expired")):
        wire.open_request(second, first.public_key, observed[0][1])


def test_frame_rejections_never_dispatch(peers):
    first, second = peers
    link = wire.NodeLink(first)
    with patch.object(wire, "_post") as post:
        for invalid in ({"_route_kind": "lan"}, {"value": float("nan")}, {"value": b"bytes"}):
            with pytest.raises(wire.NodeLinkError, match="node_request_invalid"):
                link.exchange(second.public_key, [route()], invalid)
        with pytest.raises(wire.NodeLinkError, match="node_frame_too_large"):
            link.exchange(second.public_key, [route()], {"arg": "a" * wire.MAX_REQUEST_BYTES})
        with pytest.raises(wire.NodeLinkError, match="node_request_invalid"):
            link.exchange(second.public_key, [route()], {"op": "invoke"}, probe=True)
        with pytest.raises(wire.NodeLinkError):
            link.exchange(first.public_key, [route()], {"op": "catalog"})
        post.assert_not_called()
    with pytest.raises(wire.NodeLinkError):
        wire.request_sender(b"")
    with pytest.raises(wire.NodeLinkError, match="node_frame_too_large"):
        wire.request_sender(b"!" * (wire.MAX_REQUEST_BYTES + 1))


def test_other_area_never_contacts_an_overlapping_lan(peers):
    first, second = peers
    lan = route("lan", "http://192.168.1.5", 0)
    overlay = route("overlay", "http://100.90.0.5", 999)
    card = NodeCard(name="Source", area="office", routes=[lan, overlay],
                    node_id=second.node_id, public_key=second.public_key)
    peer = Peer(card=card, pairing="pair")
    link = wire.NodeLink(first)
    with patch.object(wire, "_post", side_effect=lambda address, raw, deadline: _ack(first, second, raw)) as post:
        for area in ("home", "office"):
            link.exchange(second.public_key, peer.addresses(area), {"op": "catalog"}, probe=True)
        assert [call.args[0] for call in post.call_args_list] == [overlay, lan]
        single = Peer(card=card.model_copy(update={"routes": [lan]}), pairing="pair")
        with pytest.raises(wire.NodeLinkError, match="node_no_route"):
            link.exchange(second.public_key, single.addresses("home"), {"op": "catalog"}, probe=True)
        assert post.call_count == 2


def test_select_by_class_before_priority_then_recover_after_three_probes(peers):
    first, second = peers
    link = wire.NodeLink(first)
    local, overlay = route(priority=999), route("overlay", "http://10.20.30.4", 1)
    external = route("public", "https://service.example.test", 0)
    routes = [external, overlay, local]
    attempts = []

    def respond(address, raw, deadline):
        attempts.append(address)
        if len(attempts) == 1:
            raise wire.NodeLinkError("node_unreachable")
        return _ack(first, second, raw)

    with patch.object(wire, "_post", side_effect=respond):
        reply = link.exchange(second.public_key, routes, {"op": "catalog"}, probe=True, allow_public=True)
        assert reply["received"]["_route_kind"] == "overlay"
        assert attempts == [local, overlay] and link.current_route(second.public_key) == overlay
        for _ in range(2):
            link.exchange(second.public_key, routes, {"op": "catalog"}, probe=True)
            assert link.current_route(second.public_key) == overlay
            assert link.exchange(second.public_key, routes, {"op": "invoke"})["received"]["_route_kind"] == "overlay"
        link.exchange(second.public_key, routes, {"op": "catalog"}, probe=True)
        assert link.current_route(second.public_key) == local
        assert external not in attempts


def test_approved_lan_added_after_public_is_used_first(peers):
    first, second = peers
    link = wire.NodeLink(first)
    local, external = route(), route("public", "https://service.example.test")
    with patch.object(wire, "_post", side_effect=lambda address, raw, deadline: _ack(first, second, raw)):
        link.exchange(second.public_key, [external], {"op": "invoke"}, allow_public=True)
        assert link.current_route(second.public_key) == external
        link.exchange(second.public_key, [external, local], {"op": "invoke"}, allow_public=True)
        assert link.current_route(second.public_key) == local


def test_catalog_deadline_reserves_time_for_late_candidates(peers):
    first, second = peers
    link = wire.NodeLink(first)
    routes = [route(url=f"http://10.60.0.{index}") for index in range(1, 9)]
    attempts = []
    now = 0.0

    def respond(address, raw, deadline):
        nonlocal now
        assert 0 < deadline - now <= 3 and deadline <= 10
        attempts.append(address)
        if address != routes[-1]:
            now = deadline
            raise wire.NodeLinkError("node_unreachable")
        return _ack(first, second, raw)

    with (patch.object(wire, "_post", side_effect=respond),
          patch.object(wire.time, "monotonic", side_effect=lambda: now)):
        link.exchange(second.public_key, routes, {"op": "catalog"}, probe=True, timeout=10)
    assert attempts == routes
    assert link.current_route(second.public_key) == routes[-1]


def test_superseded_route_cannot_become_active_from_late_response(peers):
    first, second = peers
    old, new = route(), route(url="http://127.0.0.1:8001")
    link = wire.NodeLink(first)
    entered, release = threading.Event(), threading.Event()

    def respond(address, raw, deadline):
        if address == old:
            entered.set()
            assert release.wait(5)
        return _ack(first, second, raw)

    with patch.object(wire, "_post", side_effect=respond), ThreadPoolExecutor(max_workers=1) as pool:
        running = pool.submit(link.exchange, second.public_key, [old], {"op": "catalog"}, probe=True)
        try:
            assert entered.wait(5)
            link.exchange(second.public_key, [new], {"op": "catalog"}, probe=True)
        finally:
            release.set()
        running.result(timeout=5)
    assert link.current_route(second.public_key) == new


def test_unsupported_crypto_cannot_send_cleartext(peers):
    first, second = peers
    with patch.dict(sys.modules, {"cryptography.hazmat.primitives.hpke": None}), patch.object(wire, "_post") as post:
        with pytest.raises(wire.NodeLinkError, match="node_crypto_unavailable"):
            wire.NodeLink(first).exchange(second.public_key, [route()], {"op": "invoke"})
        post.assert_not_called()


def test_catalog_probe_never_reuses_mutable_call_input(peers):
    first, second = peers
    payload = {"op": "catalog"}
    attempts = []

    def respond(address, raw, deadline):
        attempts.append(address)
        if len(attempts) == 1:
            payload.update(op="invoke")
            raise wire.NodeLinkError("node_outcome_unknown")
        return _ack(first, second, raw)

    with patch.object(wire, "_post", side_effect=respond):
        result = wire.NodeLink(first).exchange(second.public_key, [route(), route("overlay", "http://10.20.30.4")],
                                                payload, probe=True)
        assert result["received"]["op"] == "catalog"
        assert len(attempts) == 2


def test_public_and_relay_need_independent_explicit_approval(peers):
    first, second = peers
    link = wire.NodeLink(first)
    external = route("public", "https://gate.example.test")
    relay = route("relay", "https://relay.example.test")
    with patch.object(wire, "_post", side_effect=lambda address, raw, deadline: _ack(first, second, raw)) as post:
        with pytest.raises(wire.NodeLinkError, match="node_no_route"):
            link.exchange(second.public_key, [external, relay], {"op": "invoke"})
        post.assert_not_called()
        link.exchange(second.public_key, [external, relay], {"op": "invoke"}, allow_public=True)
        assert post.call_args.args[0] == external
        link.exchange(second.public_key, [external, relay], {"op": "invoke"}, allow_relay=True)
        assert post.call_args.args[0] == relay
        with pytest.raises(wire.NodeLinkError, match="node_no_route"):
            link.exchange(second.public_key, [relay], {"op": "invoke"})


@pytest.mark.parametrize(("code", "probe"), [
    ("node_auth_failed", False), ("node_http_rejected", True), ("node_outcome_unknown", False),
    ("node_response_invalid", True),
])
def test_does_not_replay_or_downgrade_on_rejection(peers, code, probe):
    first, second = peers
    link = wire.NodeLink(first)
    routes = [route(), route("overlay", "http://10.20.30.4")]
    with patch.object(wire, "_post", side_effect=wire.NodeLinkError(code)) as post:
        with pytest.raises(wire.NodeLinkError, match=code):
            link.exchange(second.public_key, routes, {"op": "catalog" if probe else "invoke"}, probe=probe)
        assert post.call_count == 1


def test_public_dual_stack_uses_same_answer_and_original_host_before_dispatch():
    first, second = Mock(), Mock()
    first.connect.side_effect = OSError("no IPv6 route")
    addresses = ["2606:4700:4700::1111", "2606:4700:4700::1001", "93.184.216.34"]
    records = [(socket.AF_INET6 if ":" in ip else socket.AF_INET, socket.SOCK_STREAM, 6, "", (ip, 443))
               for ip in addresses]
    with (patch.object(socket, "getaddrinfo", return_value=records) as resolve,
          patch.object(socket, "socket", side_effect=[first, second]) as create,
          patch.object(ssl, "create_default_context") as tls):
        connected = wire._connect(route("public", "https://example.test"), wire.time.monotonic() + 3)
        assert connected is tls.return_value.wrap_socket.return_value
        resolve.assert_called_once_with("example.test", 443, type=socket.SOCK_STREAM)
        assert create.call_count == 2
        first.close.assert_called_once()
        first.connect.assert_called_once_with((addresses[0], 443))
        second.connect.assert_called_once_with((addresses[2], 443))
        tls.return_value.wrap_socket.assert_called_once_with(second, server_hostname="example.test")


def test_certificate_failure_never_switches_to_next_dns_answer():
    records = [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (ip, 443)) for ip in ("93.184.216.34", "93.184.216.35")]
    with (patch.object(socket, "getaddrinfo", return_value=records), patch.object(socket, "socket") as create,
          patch.object(ssl, "create_default_context") as tls):
        tls.return_value.wrap_socket.side_effect = ssl.SSLCertVerificationError()
        with pytest.raises(wire.NodeLinkError, match="node_auth_failed"):
            wire._post(route("relay", "https://example.test"), b"synthetic", wire.time.monotonic() + 3)
        create.assert_called_once()
        create.return_value.close.assert_called_once()


def test_public_dns_must_not_mix_in_private_addresses(peers):
    first, second = peers
    responses = [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (ip, 443))
                 for ip in ("93.184.216.34", "169.254.169.254")]
    with patch.object(socket, "getaddrinfo", return_value=responses), patch.object(socket, "socket") as opened:
        with pytest.raises(wire.NodeLinkError, match="node_auth_failed"):
            wire.NodeLink(first).exchange(second.public_key, [route("public", "https://example.test")],
                                          {"op": "invoke"}, allow_public=True)
        opened.assert_not_called()


def test_never_falls_back_on_tls_verification_failure(peers):
    first, second = peers
    with patch.object(wire, "_connect", side_effect=ssl.SSLCertVerificationError("unsupported")) as opened:
        with pytest.raises(wire.NodeLinkError, match="node_auth_failed"):
            wire.NodeLink(first).exchange(second.public_key, [route(), route(url="http://127.0.0.1:9000")],
                                          {"op": "invoke"})
        assert opened.call_count == 1


@pytest.mark.parametrize(("headers", "expected"), [
    (f"Content-Length: {wire.MAX_RESPONSE_BYTES + 1}", "node_frame_too_large"),
    ("Content-Length: 0\r\nContent-Encoding: gzip", "node_response_invalid"),
])
def test_invalid_http_envelope_fails_before_reading_body(peers, headers, expected):
    first, second = peers
    client, server = socket.socketpair()
    with client, server, patch.object(wire, "_connect", return_value=client) as opened:
        server.sendall(f"HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\n{headers}\r\n\r\n".encode())
        with pytest.raises(wire.NodeLinkError, match=expected):
            wire.NodeLink(first).exchange(second.public_key, [route(), route(url="http://127.0.0.1:9000")],
                                          {"op": "invoke"}, timeout=2)
        assert opened.call_count == 1


def test_no_replay_when_peer_closes_after_receiving_call(peers):
    first, second = peers
    client, server = socket.socketpair()
    with client, server, patch.object(wire, "_connect", return_value=client) as opened:
        server.shutdown(socket.SHUT_WR)
        with pytest.raises(wire.NodeLinkError, match="node_outcome_unknown"):
            wire.NodeLink(first).exchange(second.public_key, [route(), route(url="http://127.0.0.1:9000")],
                                          {"op": "invoke"}, timeout=2)
        assert opened.call_count == 1
        server.settimeout(2)
        request = b""
        while chunk := server.recv(2048):
            request += chunk
        _, payload = wire.open_request(second, first.public_key, request.split(b"\r\n\r\n", 1)[1])
        assert payload == {"op": "invoke", "_route_kind": "lan"}


def test_timer_failure_closes_socket_before_dispatch(peers):
    first, second = peers
    client, server = socket.socketpair()
    with client, server, patch.object(wire, "_connect", return_value=client):
        with (patch.object(threading.Timer, "start", side_effect=RuntimeError),
              pytest.raises(wire.NodeLinkError, match="node_busy")):
            wire.NodeLink(first).exchange(second.public_key, [route()], {"op": "invoke"})
        assert client.fileno() == -1


def test_direct_loopback_rejects_redirects_and_does_not_copy_env_proxy(peers, monkeypatch):
    first, second = peers
    seen = []

    class Listener(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_POST(self):
            raw = self.rfile.read(int(self.headers["Content-Length"]))
            seen.append((self.path, dict(self.headers)))
            reply = _ack(first, second, raw)
            self.send_response(200 if len(seen) == 1 else 307)
            self.send_header("Content-Type", "application/octet-stream")
            self.send_header("Location", "/unexpected")
            self.send_header("Content-Length", str(len(reply)))
            self.end_headers()
            self.wfile.write(reply)

    monkeypatch.setenv("HTTP_PROXY", "http://127.0.0.1:2")
    monkeypatch.setenv("NO_PROXY", "")
    with ThreadingHTTPServer(("127.0.0.1", 0), Listener) as server:
        thread = threading.Thread(target=server.serve_forever, args=(0.02,), daemon=True)
        thread.start()
        try:
            routes = [route(url=f"http://127.0.0.1:{server.server_port}")]
            link = wire.NodeLink(first)
            result = link.exchange(second.public_key, routes, {"op": "invoke"})
            assert result["received"]["_route_kind"] == "lan"
            with pytest.raises(wire.NodeLinkError, match="node_http_rejected"):
                link.exchange(second.public_key, routes, {"op": "invoke"})
        finally:
            server.shutdown()
            thread.join(2)
    assert len(seen) == 2
    for path, headers in seen:
        assert path == "/v1/node-link/exchange"
        assert "Cookie" not in headers and "Authorization" not in headers
