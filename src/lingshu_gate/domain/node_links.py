"""节点互联管理契约。名片仅描述对端，不能代替本机批准。"""

from __future__ import annotations

from typing import Annotated, Literal, Self

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter, field_validator, model_validator

from lingshu_gate.transports.node_link import NodeLinkError, NodeRoute, node_id

Fingerprint = Annotated[str, Field(pattern=r"^[a-f0-9]{64}$")]
ServiceId = Annotated[str, Field(pattern=r"^[a-zA-Z0-9_.-]{1,256}$")]
ToolId = Annotated[str, Field(min_length=1, max_length=512)]


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, frozen=True, hide_input_in_errors=True)


class AddressBook(StrictModel):
    name: str = Field(min_length=1, max_length=64)
    area: str = Field(min_length=1, max_length=32)
    routes: list[NodeRoute] = Field(min_length=1, max_length=8)

    @field_validator("name", "area")
    @classmethod
    def clean_label(cls, value: str) -> str:
        if not value.isprintable() or not value.strip():
            raise ValueError("node_label_invalid")
        return value.strip()

    @field_validator("routes")
    @classmethod
    def distinct_routes(cls, routes: list[NodeRoute]) -> list[NodeRoute]:
        if len({route.url for route in routes}) != len(routes):
            raise ValueError("node_duplicate_route")
        return routes


class NodeCard(AddressBook):
    node_id: Fingerprint
    public_key: str = Field(min_length=86, max_length=86)

    @model_validator(mode="after")
    def verify(self) -> Self:
        if node_id(self.public_key) != self.node_id:
            raise NodeLinkError("node_identity_invalid")
        return self


class Share(StrictModel):
    server_id: ServiceId
    mode: Literal["read", "write", "selected"]
    tool_ids: list[ToolId] = Field(default_factory=list, max_length=5000)
    private_only: bool = True

    @model_validator(mode="after")
    def check_tools(self) -> Self:
        if (self.mode == "selected") != bool(self.tool_ids) or len(self.tool_ids) != len(set(self.tool_ids)):
            raise ValueError("node_share_invalid")
        return self


class BoundShare(StrictModel):
    rule: Share
    # 源服务重建、工具重新审核或撤销共享后，旧快照不得自动复用。
    binding: str
    generation: str
    selected: dict[str, str]


class Peer(StrictModel):
    card: NodeCard
    pairing: str
    enabled: bool = True
    allow_public: bool = False
    allow_relay: bool = False
    shares: list[BoundShare] = Field(default_factory=list, max_length=100)

    def addresses(self, local_area: str) -> list[NodeRoute]:
        # 异地内网可能重叠，同一地址可能指向本地的另一台机器。经子网路由访问时需明确标记为组网。
        return [route for route in self.card.routes if route.kind != "lan" or local_area == self.card.area]


class Network(StrictModel):
    local: NodeCard
    discoverable: bool = False
    peers: dict[Fingerprint, Peer] = Field(default_factory=dict, max_length=64)


class Change(StrictModel):
    expected_revision: int = Field(ge=0)


class LocalChange(Change, AddressBook):
    action: Literal["local"]
    discoverable: bool = False


class PeerChange(Change):
    action: Literal["peer"]
    card: NodeCard
    enabled: bool
    allow_public: bool
    allow_relay: bool


class ShareChange(Change):
    action: Literal["share"]
    node_id: Fingerprint
    shares: list[Share] = Field(max_length=100)

    @field_validator("shares")
    @classmethod
    def distinct_services(cls, shares: list[Share]) -> list[Share]:
        if len(set(item.server_id for item in shares)) != len(shares):
            raise ValueError("node_share_invalid")
        return shares


class PeerAction(Change):
    action: Literal["remove", "sync"]
    node_id: Fingerprint


Mutation = LocalChange | PeerChange | ShareChange | PeerAction
parse_change: TypeAdapter[Mutation] = TypeAdapter(Annotated[Mutation, Field(discriminator="action")])
