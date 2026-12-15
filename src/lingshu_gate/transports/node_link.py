"""节点互联传输。身份密钥只在内存中使用，持久化、成员信任与业务授权由调用方负责。"""

from __future__ import annotations

import base64
import hashlib
import http.client
import ipaddress
import json
import math
import re
import secrets
import socket
import ssl
import struct
import threading
import time
from collections import OrderedDict
from dataclasses import dataclass, field
from typing import Any, Literal
from urllib.parse import urlsplit

from cryptography.exceptions import InvalidSignature, InvalidTag, UnsupportedAlgorithm
from cryptography.hazmat.primitives.asymmetric import ed25519, x25519
from pydantic import BaseModel, ConfigDict, Field, ValidationInfo, field_validator

from lingshu_gate.domain.tool_structure import checked_json_size
from lingshu_gate.endpoint_security import is_canonical_rfc1918_ipv4, validate_streamable_http_endpoint
from lingshu_gate.service_io import canonical, unique_pairs

EXCHANGE_PATH = "/v1/node-link/exchange"
MAX_REQUEST_BYTES = 1024 * 1024
MAX_RESPONSE_BYTES = 8 * 1024 * 1024
_CLOCK_SKEW = 90
_KINDS = ("lan", "overlay", "public", "relay")
# 固定头依次为版本、请求或响应、线路、秒级时间、随机请求 ID、两端身份摘要。
_HEADER = struct.Struct("!4sBBQ16s32s32s")
_SIGNATURE_SIZE = 64
_OVERHEAD = _HEADER.size + 32 + 16 + _SIGNATURE_SIZE  # X25519 封装、公钥密文的 GCM 标签、Ed25519 签名
_DNS_SLOTS = threading.BoundedSemaphore(8)
_OVERLAY_IPV4 = ipaddress.IPv4Network("100.64.0.0/10")
_OVERLAY_IPV6 = ipaddress.IPv6Network("fc00::/7")
_METADATA_ADDRESSES = {ipaddress.ip_address("100.100.100.200"), ipaddress.ip_address("fd00:ec2::254")}


class NodeLinkError(RuntimeError):
    """稳定的安全错误码。禁止附带原地址、响应正文或异常链。"""

    def __init__(self, code: str):
        self.code = code
        super().__init__(code)


def _public_ip(host: str) -> bool:
    ip = ipaddress.ip_address(host)
    return (ip.is_global and not ip.is_multicast and not ip.is_reserved
            and not (isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped))


def is_overlay_ip(host: str) -> bool:
    """只判断节点组网额外允许的共享地址和 ULA。排除云元数据及带作用域的地址。"""
    if not isinstance(host, str) or "%" in host:
        return False
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        return False
    if ip in _METADATA_ADDRESSES:
        return False
    return ip in _OVERLAY_IPV4 if isinstance(ip, ipaddress.IPv4Address) else ip in _OVERLAY_IPV6


class NodeRoute(BaseModel):
    """一条经管理员批准的固定来源，线路类别由发起节点按自身网络区域确定。"""

    model_config = ConfigDict(extra="forbid", strict=True, frozen=True, hide_input_in_errors=True)
    kind: Literal["lan", "overlay", "public", "relay"]
    url: str = Field(min_length=1, max_length=512)
    priority: int = Field(default=100, ge=0, le=999)

    @field_validator("url")
    @classmethod
    def _origin(cls, value: str, info: ValidationInfo) -> str:
        parsed = urlsplit(value)
        host = parsed.hostname
        if not host or not value.isascii() or parsed.scheme not in {"http", "https"} or parsed.port == 0:
            raise ValueError("node_origin_invalid")
        raw_host = f"[{host}]" if ":" in host else host
        origin = f"{parsed.scheme}://{raw_host}" + (f":{parsed.port}" if parsed.port is not None else "")
        # 对照原文检查，拒绝解析器可能忽略的空查询、用户信息、控制字符和附加路径。
        if value.lower() not in {origin, origin + "/"}:
            raise ValueError("node_origin_invalid")
        overlay = info.data.get("kind") == "overlay" and is_overlay_ip(host)
        if not overlay:
            # 普通 MCP 的 HTTP 白名单保持原样，额外网段仅供已核对地址的加密节点线路使用。
            validate_streamable_http_endpoint(value, allow_rfc1918_declaration=True)
        try:
            ip = ipaddress.ip_address(host)
        except ValueError:
            ip = None
        if info.data.get("kind") in {"lan", "overlay"}:
            if not overlay and host not in {"localhost", "::1"} and not (
                isinstance(ip, ipaddress.IPv4Address) and (ip.is_loopback or is_canonical_rfc1918_ipv4(host))
            ):
                raise ValueError("node_private_ip_required")
        elif (parsed.scheme != "https" or host == "localhost" or (ip and not _public_ip(host))
              or (not ip and (host.count(".") < 1 or host.rsplit(".", 1)[1].isdigit()))):
            raise ValueError("node_public_https_required")
        authority = f"[{ip}]" if isinstance(ip, ipaddress.IPv6Address) else host
        if parsed.port and parsed.port != (443 if parsed.scheme == "https" else 80):
            authority += f":{parsed.port}"
        return f"{parsed.scheme}://{authority}"


def _key_text(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _public_bytes(public_key: str) -> bytes:
    if not isinstance(public_key, str) or not re.fullmatch(r"[A-Za-z0-9_-]{86}", public_key):
        raise NodeLinkError("node_identity_invalid")
    raw = base64.urlsafe_b64decode(public_key + "==")
    if _key_text(raw) != public_key or not any(raw[:32]) or not any(raw[32:]):
        raise NodeLinkError("node_identity_invalid")
    return raw


def node_id(public_key: str) -> str:
    return hashlib.sha256(_public_bytes(public_key)).hexdigest()


@dataclass(frozen=True, repr=False)
class NodeIdentity:
    """独立的签名密钥与加密密钥，共同确定一个节点的不可变身份。"""

    _signer: ed25519.Ed25519PrivateKey
    _recipient: x25519.X25519PrivateKey

    @classmethod
    def generate(cls) -> NodeIdentity:
        return cls(ed25519.Ed25519PrivateKey.generate(), x25519.X25519PrivateKey.generate())

    @classmethod
    def from_bytes(cls, raw: bytes) -> NodeIdentity:
        if not isinstance(raw, bytes) or len(raw) != 64 or not any(raw[:32]) or not any(raw[32:]):
            raise NodeLinkError("node_identity_invalid")
        return cls(ed25519.Ed25519PrivateKey.from_private_bytes(raw[:32]),
                   x25519.X25519PrivateKey.from_private_bytes(raw[32:]))

    def private_bytes(self) -> bytes:
        return self._signer.private_bytes_raw() + self._recipient.private_bytes_raw()

    @property
    def public_key(self) -> str:
        return _key_text(self._signer.public_key().public_bytes_raw() + self._recipient.public_key().public_bytes_raw())

    @property
    def node_id(self) -> str:
        return node_id(self.public_key)


def _hpke() -> Any:
    # 旧版本 cryptography 仍能启动单机 Gate，但不能降级为明文互联。
    try:
        from cryptography.hazmat.primitives.hpke import AEAD, KDF, KEM, Suite
        return Suite(KEM.X25519, KDF.HKDF_SHA256, AEAD.AES_256_GCM)
    except (ImportError, UnsupportedAlgorithm):
        raise NodeLinkError("node_crypto_unavailable") from None


def _seal(identity: NodeIdentity, peer: str, request_id: str, payload: dict[str, Any], *, route: int | None) -> bytes:
    if (not isinstance(payload, dict) or "_route_kind" in payload
            or not isinstance(request_id, str) or not re.fullmatch(r"[0-9a-f]{32}", request_id)):
        raise NodeLinkError("node_request_invalid")
    recipient = _public_bytes(peer)
    if identity.public_key == peer:
        raise NodeLinkError("node_identity_invalid")
    limit = MAX_REQUEST_BYTES if route is not None else MAX_RESPONSE_BYTES
    try:
        checked_json_size(payload, max_bytes=limit - _OVERHEAD, max_nodes=400_000, max_depth=80)
        plaintext = canonical(payload)
    except (TypeError, ValueError, RecursionError) as error:
        if str(error) in {"tool_structure_size_limit", "tool_structure_complexity_limit"}:
            raise NodeLinkError("node_frame_too_large") from None
        raise NodeLinkError("node_request_invalid") from None
    if len(plaintext) + _OVERHEAD > limit:
        raise NodeLinkError("node_frame_too_large")
    header = _HEADER.pack(b"LGN1", int(route is None), route if route is not None else 255,
                          int(time.time()), bytes.fromhex(request_id), bytes.fromhex(identity.node_id),
                          hashlib.sha256(recipient).digest())
    try:
        # RFC 9180 单次 HPKE 每条消息独立封装；Ed25519 验证对方确实持有发送端私钥。
        encrypted = _hpke().encrypt(plaintext, x25519.X25519PublicKey.from_public_bytes(recipient[32:]), info=header)
        signed = header + encrypted
        return signed + identity._signer.sign(signed)
    except (ValueError, UnsupportedAlgorithm):
        raise NodeLinkError("node_identity_invalid") from None


def _header(raw: bytes, *, response: bool) -> tuple[int, int, str, str, str]:
    if not isinstance(raw, bytes) or len(raw) < _OVERHEAD + 2:
        raise NodeLinkError("node_auth_failed")
    if len(raw) > (MAX_RESPONSE_BYTES if response else MAX_REQUEST_BYTES):
        raise NodeLinkError("node_frame_too_large")
    magic, direction, route, timestamp, digest, sender, receiver = _HEADER.unpack_from(raw)
    if (magic != b"LGN1" or direction != int(response)
            or (route != 255 if response else route >= len(_KINDS))):
        raise NodeLinkError("node_auth_failed")
    return route, timestamp, digest.hex(), sender.hex(), receiver.hex()


def request_sender(raw: bytes) -> str:
    """仅用于查找已配对公钥，不能把未验证的头用于授权。"""
    return _header(raw, response=False)[3]


def _open(identity: NodeIdentity, peer: str, raw: bytes, *, reply_to: str | None = None) -> tuple[str, dict[str, Any]]:
    route, timestamp, request_id, sender, receiver = _header(raw, response=reply_to is not None)
    if (sender != node_id(peer) or receiver != identity.node_id or sender == receiver
            or (reply_to is not None and reply_to != request_id)):
        raise NodeLinkError("node_auth_failed")
    try:
        signer = ed25519.Ed25519PublicKey.from_public_bytes(_public_bytes(peer)[:32])
        signer.verify(raw[-_SIGNATURE_SIZE:], raw[:-_SIGNATURE_SIZE])
        if abs(int(time.time()) - timestamp) > _CLOCK_SKEW:
            raise NodeLinkError("node_request_expired")
        data = _hpke().decrypt(raw[_HEADER.size:-_SIGNATURE_SIZE], identity._recipient, info=raw[:_HEADER.size])
    except (InvalidSignature, InvalidTag, ValueError, UnsupportedAlgorithm):
        raise NodeLinkError("node_auth_failed") from None
    try:
        value = json.loads(data.decode("utf-8"), object_pairs_hook=unique_pairs)
        if not isinstance(value, dict) or "_route_kind" in value:
            raise ValueError
        checked_json_size(value, max_bytes=len(data), max_nodes=400_000, max_depth=80)
    except (ValueError, TypeError, RecursionError):
        raise NodeLinkError("node_response_invalid" if reply_to else "node_request_invalid") from None
    if reply_to is None:
        value["_route_kind"] = _KINDS[route]
    return request_id, value


def open_request(identity: NodeIdentity, peer: str, raw: bytes) -> tuple[str, dict[str, Any]]:
    """验证后须由接收方跨重启原子占用请求 ID，保留时间应覆盖整个双向时钟偏差窗口。"""
    return _open(identity, peer, raw)


def seal_response(identity: NodeIdentity, peer: str, request_id: str, payload: dict[str, Any]) -> bytes:
    return _seal(identity, peer, request_id, payload, route=None)


def _remaining(deadline: float) -> float:
    available = deadline - time.monotonic()
    if available <= 0:
        raise TimeoutError
    return available


def _resolve_public(host: str, port: int, deadline: float) -> list[str]:
    # DNS 没有可移植的请求超时。限制后台未完成查询总数，只连接本次解析并核验过的数字地址。
    if not _DNS_SLOTS.acquire(blocking=False):
        raise NodeLinkError("node_unreachable")
    ready = threading.Event()
    answers: list[str] = []

    def resolve() -> None:
        try:
            answers.extend(str(row[4][0]) for row in socket.getaddrinfo(host, port, type=socket.SOCK_STREAM))
        except OSError:
            pass
        finally:
            _DNS_SLOTS.release()
            ready.set()

    try:
        threading.Thread(target=resolve, daemon=True, name="gate-node-dns").start()
    except RuntimeError:
        _DNS_SLOTS.release()
        raise NodeLinkError("node_unreachable") from None
    if not ready.wait(_remaining(deadline)) or not answers:
        raise NodeLinkError("node_unreachable")
    if len(answers) > 64 or not all(_public_ip(address) for address in answers):
        raise NodeLinkError("node_auth_failed")
    # 保留系统首选地址，给另一种地址族一次尽早连接的机会。先核对全部解析结果再限制尝试次数。
    candidates = list(dict.fromkeys(answers))
    alternate = next((ip for ip in candidates if (":" in ip) != (":" in candidates[0])), None)
    if alternate is not None:
        candidates.remove(alternate)
        candidates.insert(1, alternate)
    return candidates[:4]


def _connect(route: NodeRoute, deadline: float) -> socket.socket:
    parsed = urlsplit(route.url)
    host, port = parsed.hostname or "", parsed.port or (443 if parsed.scheme == "https" else 80)
    addresses = (_resolve_public(host, port, deadline) if route.kind in {"public", "relay"}
                 else ["127.0.0.1" if host == "localhost" else host])
    for index, address in enumerate(addresses):
        # 仅在 TCP 建连失败时换用同次解析的其他地址。进入 TLS 后不能通过换 IP 绕过认证失败。
        sock = None
        try:
            sock = socket.socket(socket.AF_INET6 if ":" in address else socket.AF_INET, socket.SOCK_STREAM)
            sock.settimeout(_remaining(deadline) / (len(addresses) - index))
            sock.connect((address, port))
        except OSError:
            if sock is not None:
                sock.close()
            if index + 1 == len(addresses):
                raise
            continue
        try:
            if parsed.scheme == "https":
                context = ssl.create_default_context()
                sock.settimeout(_remaining(deadline))
                return context.wrap_socket(sock, server_hostname=host)
            return sock
        except BaseException:
            sock.close()
            raise
    raise NodeLinkError("node_unreachable")


def _interrupt(sock: socket.socket) -> None:
    try:
        sock.shutdown(socket.SHUT_RDWR)
    except OSError:
        pass


def _post(route: NodeRoute, raw: bytes, deadline: float) -> bytes:
    # HTTPConnection 直接使用已连接套接字，禁止环境代理、重定向、自动重连和来路身份头。
    parsed = urlsplit(route.url)
    try:
        sock = _connect(route, min(deadline, time.monotonic() + 3))
    except ssl.SSLError:
        raise NodeLinkError("node_auth_failed") from None
    except OSError:
        raise NodeLinkError("node_unreachable") from None
    connection = http.client.HTTPConnection(parsed.hostname or "", parsed.port)
    connection.auto_open = 0
    connection.sock = sock
    # 每个 read 都在超时前收到一个字节也不允许延长整次请求。
    timer = threading.Timer(max(0.001, deadline - time.monotonic()), _interrupt, (sock,))
    timer.daemon = True
    try:
        try:
            timer.start()
        except RuntimeError:
            raise NodeLinkError("node_busy") from None
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise NodeLinkError("node_unreachable")
        sock.settimeout(remaining)
        media = "application/octet-stream"
        connection.request("POST", EXCHANGE_PATH, body=raw, headers={
            "Host": parsed.netloc, "Content-Type": media, "Accept": media, "Connection": "close",
        })
        with connection.getresponse() as response:
            if response.status != 200:
                raise NodeLinkError("node_http_rejected")
            if (response.headers.get_content_type() != media
                    or response.headers.get("Content-Encoding", "identity").lower() != "identity"):
                raise NodeLinkError("node_response_invalid")
            if response.length is not None and response.length > MAX_RESPONSE_BYTES:
                raise NodeLinkError("node_frame_too_large")
            data = response.read(MAX_RESPONSE_BYTES + 1)
            _remaining(deadline)
            if len(data) > MAX_RESPONSE_BYTES:
                raise NodeLinkError("node_frame_too_large")
            return data
    except (OSError, http.client.HTTPException):
        # 请求体可能已进入网络。业务结果未明，调用方不能换地址重放。
        raise NodeLinkError("node_outcome_unknown") from None
    finally:
        timer.cancel()
        connection.close()


@dataclass
class _Health:
    configured: frozenset[NodeRoute]
    active: NodeRoute | None = None
    recovering: NodeRoute | None = None
    successes: int = 0
    latencies: dict[NodeRoute, float] = field(default_factory=dict)

    def record(self, route: NodeRoute, elapsed: float, *, probe: bool) -> None:
        self.latencies[route] = (self.latencies.get(route, elapsed) * 3 + elapsed) / 4
        if not probe and self.active == route:
            # 高频业务不能打断不同线路上已经积累的恢复探测次数。
            return
        if probe and self.active and route != self.active:
            self.successes = self.successes + 1 if self.recovering == route else 1
            self.recovering = route
            if self.successes < 3:
                return
        self.active, self.recovering, self.successes = route, None, 0


class NodeLink:
    """每个入口独立观测线路。运行时状态只影响选路顺序，不能扩展调用方批准的范围。"""

    def __init__(self, identity: NodeIdentity):
        self.identity = identity
        self._lock = threading.Lock()
        self._states: OrderedDict[str, _Health] = OrderedDict()

    def current_route(self, public_key: str) -> NodeRoute | None:
        with self._lock:
            state = self._states.get(public_key)
            return state.active if state else None

    def exchange(self, public_key: str, routes: list[NodeRoute], payload: dict[str, Any], *,
                 allow_public: bool = False, allow_relay: bool = False, probe: bool = False,
                 timeout: float = 30, catalog_hint: str | None = None) -> dict[str, Any]:
        if (type(timeout) not in (int, float) or not math.isfinite(timeout) or timeout <= 0
                or not isinstance(payload, dict) or (probe and payload != {"op": "catalog"})):
            raise NodeLinkError("node_request_invalid")
        if probe:
            # 探活允许换路；每次尝试固定为纯目录请求，外层并发修改不能把它替换成工具调用。
            payload = {"op": "catalog"}
            if catalog_hint is not None:
                if not isinstance(catalog_hint, str) or not re.fullmatch(r"[0-9a-f]{64}", catalog_hint):
                    raise NodeLinkError("node_request_invalid")
                payload["hint"] = catalog_hint
        configured = frozenset(routes)
        allowed = [item for item in routes if (item.kind != "public" or allow_public is True)
                   and (item.kind != "relay" or allow_relay is True)]
        if not allowed:
            raise NodeLinkError("node_no_route")
        deadline = time.monotonic() + timeout
        with self._lock:
            state = self._states.get(public_key)
            if state is None or state.configured != configured:
                # 地址、类别或优先级变动时丢弃旧记录，迟到的旧请求也不能覆盖新配置。
                self._states[public_key] = state = _Health(configured)
            self._states.move_to_end(public_key)
            if len(self._states) > 256:
                self._states.popitem(last=False)
            if state.active not in allowed:
                state.active, state.recovering, state.successes = None, None, 0
            # 优先级相同的地址由目录探活补齐延迟样本，普通业务使用最近验证的首选路径。
            unmeasured = -1 if probe else math.inf
            allowed.sort(key=lambda r: (_KINDS.index(r.kind), r.priority, state.latencies.get(r, unmeasured)))
            if not probe and state.active:
                allowed.remove(state.active)
                allowed.insert(0, state.active)

        for index, route in enumerate(allowed):
            started = time.monotonic()
            if started >= deadline:
                break
            request_id = secrets.token_hex(16)
            raw = _seal(self.identity, public_key, request_id, payload, route=_KINDS.index(route.kind))
            try:
                # 在一次同步内给每条候选线路预留机会，避免前几个超时地址耗尽全部探测时间。
                remaining_routes = len(allowed) - index
                budget = min(3, (deadline - started) / remaining_routes)
                reply = _post(route, raw, started + budget if probe else deadline)
                _, result = _open(self.identity, public_key, reply, reply_to=request_id)
            except NodeLinkError as error:
                # 只有确定未派发，或明确只读的目录探活在链路中断时，才可尝试下一条已批准线路。
                with self._lock:
                    if state.active == route:
                        state.active = None
                    if state.recovering == route:
                        state.recovering, state.successes = None, 0
                if error.code != "node_unreachable" and not (probe and error.code == "node_outcome_unknown"):
                    raise
                continue
            with self._lock:
                state.record(route, time.monotonic() - started, probe=probe)
            return result
        raise NodeLinkError("node_unreachable")
