# Node links

[简体中文](zh-CN/node-links.md) · [Documentation index](README.md) · [Client authorizations](my-authorizations.md)

> Node links are available from 0.5.15. Upgrade every participating Gate before pairing. Review the [release guide](releases.md) before upgrading or rolling back.

Any Gate can be the client entry point. Suppose A is closest to the user and B runs an MCP service. Once B shares it with A, the administrator of A can grant access to users on A. A user needs only an account and token on A. The client connects to A's `/mcp` endpoint. Using B as the entry point requires a separate account and authorization on B.

## Start with two Gates

Use an administrator session with system settings management permission on each Gate. Replace the example addresses with addresses reachable from the other node. Use HTTPS or another trusted channel for the Console and client connections.

1. **Publish a service on B.** Follow [First call](first-call.md) to connect the `demo` service, review its classifications and publish them. Verify that `gate_demo_note_read` works on B.
2. **Configure both nodes.** In **Node links → Configure local node**, enter a name, network area and route on each Gate. For two hosts on the same LAN, use area `lab` on both, `http://10.60.0.10:8000` on A and `http://10.60.0.11:8000` on B. Choose **Preview changes**, review, then **Save changes**.
3. **Add each other.** On A, choose **Local card → Copy card**. Give the JSON to the administrator of B to paste into **Add node**. Repeat in the other direction. Verify all 64 hexadecimal characters of each fingerprint and every address over a separate trusted channel before enabling either link. Cards include public keys and internal addresses. Limit distribution. After address changes, verify the updated card and edit **Routes** on the peer.
4. **Share from B to A.** On B, open **Sharing** in A's row. Set `demo` to **Read**, keep the default **Private only**, preview and save. A new link shares nothing by default. **Read/write** includes eligible tools published later. Choose **Selected tools** to limit the share to a specific set.
5. **Check B's catalog on A.** After pairing or sharing changes, a signed hint asks the peer to fetch the catalog. Enabled peers also sync independently about every 30 seconds. Refresh the page to check connection status, the active route and counts. To fetch immediately, choose **Sync → Sync now** in B's row. If B goes offline, local services on A and other reachable peers remain available.
6. **Authorize on A.** Under **Service & tool access**, grant a regular local user read access to the `demo` service from B. As that user, create or edit the client's token under [Client authorizations](my-authorizations.md). Use `tools.read` and an independent MCP scope with continuous read-only access to that remote service alone. Effective access is limited by B's current share, the user's permissions on A and the client's authorization.
7. **Verify access.** With that token, use on-demand discovery at A's `/mcp`. Search for `gate_demo` with `gate_catalog_search`. Use the `tool_ref` returned by A for `gate_demo_note_read` with `gate_tool_describe`, then call `gate_tool_invoke` with the current `schema_revision` and empty arguments `{}`. The read should work and `gate_demo_note_write` should be absent from search. Set the share on B to **Off**, sync again on A and refresh the client. The old reference should no longer permit a new invocation.

To use C through the same client, link A directly to C and have C share its services with A. B cannot pass imported services on to A. Under **Configure local node**, operators can opt in to having their card and addresses appear under **Suggested peers** on other Gates. Suggestions are off by default. **Review and add** still requires verification and approval on both sides.

## How changes affect authorization

The entry Gate assigns a separate instance ID to each imported service. Directory searches and descriptions include `origin_node_name`, `origin_node_id` and `origin_server_id`. Pass `origin_node_id` to `gate_catalog_search` or `gate_instance_list` to filter already-visible results. Use the returned `tool_ref` and `instance_id` when calling. A node becomes visible to a user through the individual services granted on that node.

Disabling a link or losing connectivity pauses access. Private-only tools temporarily disappear from the synchronized directory when only public routes remain. After recovery, selected tools retain their grants if the service identity, tool contract and source review revision are unchanged. Removing and adding a peer again, or revoking and recreating a share, creates a new instance that needs new grants.

If **Shared out** shows items to check, verify the service is running and tools are published. If the source service is replaced or a selected tool is re-reviewed, its prior approval no longer applies. Verify the new target or contract. To replace the share, save it as **Off** before approving the new scope. Legacy account-following API tokens do not acquire remote tools.

## Route selection

Configure 1–8 distinct origins per node, with a scheme, host and optional port. Omit paths, credentials, queries and fragments. The initiating node uses only approved addresses in this order.

| Order | Route | Address and conditions |
| --- | --- | --- |
| 1 | LAN | Same network area. Use HTTP or HTTPS with a literal RFC 1918 private IPv4 address, such as `http://10.60.0.11:8000` |
| 2 | Overlay | Private IPv4 as above, plus `100.64.0.0/10` and IPv6 ULA `fc00::/7`, such as `http://[fd12:3456::11]:8000`. Gate skips LAN addresses in other areas to avoid overlapping subnets. If your overlay routes that subnet, label the address **Overlay** at the entry node |
| 3 | Public | Enable **Allow public** explicitly. Use a public HTTPS endpoint with a valid certificate, such as `https://gate-b.example.org` |
| 4 | Relay | Enable **Allow relay** separately. Use an operator-configured HTTPS reverse proxy with a fixed upstream Gate, such as `https://relay-b.example.org` |

Within a tier, lower priorities win (0–999, default 100). Measured latency breaks ties. Calls prefer the last verified route. After failover, a better route must pass three consecutive catalog probes before calls switch back.

Use IP literals on LAN and overlay routes. Private hostnames are unsupported. Loopback works only in the same network namespace. Overlay routes exclude the cloud metadata addresses `100.100.100.200` and `fd00:ec2::254`. These additional ranges apply only to node links. Existing MCP address restrictions stay in place.

**For Docker deployments**, check the host port mapping, private firewall rules and routes available to the initiating Core container. The repository's `compose.yaml` and `compose.prod.yaml` publish the port on host loopback by default. Direct links between hosts need a reachable private listener. At deployment time you can set `LINGSHU_GATE_BIND_ADDRESS` to a specific private host IP and restrict access to trusted peers. Put this IP and the published host port on the card. If the overlay runs only on the host, check that Core can reach the target subnet through it. Use **Sync** on both sides and verify the address in **Connection**. The two directions can take different routes.

Public and relay routes are off by default. Both nodes must allow that route type and the provider must clear **Private only** for the service. Every DNS answer must be a public address. When the first TCP connection to a dual-stack host fails, Gate tries the other address family next. It considers up to four addresses from one lookup and checks the certificate against the original hostname. Connections ignore environment proxies and reject redirects.

Gate can try another route for an invocation only when a connection failure occurs before dispatch. Read-only catalog probes can also switch routes after a transport interruption. Authentication failures, HTTP rejections and business errors never trigger replay. For `node_outcome_unknown`, check the provider's invocation records and the downstream result before considering another write.

## Deployment and security boundaries

- **Before upgrading.** Gate reserves the instance ID format `link-` followed by 32 lowercase hexadecimal digits. Check that local services do not already use this exact format. Each Gate keeps its own database, keys and accounts. Upgrade each Gate before enabling links.
- **Capacity.** A Gate can link to 64 peers. Each peer can receive up to 100 services and 5,000 candidate tools. Continuous sharing counts the entire discovered service catalog toward that limit. Message size limits also apply. Try **Selected tools** if you see `node_frame_too_large`. Each Gate retains its own argument validation concurrency limit. Wait for capacity if you receive `node_busy`.
- **Sharing.** Only reviewed, published business MCP tools hosted locally are eligible. Management tools, services using personal or managed credentials, and imported services are excluded. Tools can run under a shared business account on the provider. The provider rechecks current access. Revocation does not cancel dispatched work. The provider audits the entry node, the user's ID on that node and the call correlation ID. Gate never forwards the entry token or browser cookies. Remote calls do not support `fileRef`.
- **Private networks.** Keep **Private only** enabled for sensitive services. The provider checks the observed source address and the signed route class. Reverse proxies, tunnels and NAT can make a public request appear to originate from a private IP. The signature authenticates the peer's declaration of route class. Isolate public ingress with separate listeners and firewall rules. Prevent public proxies from reaching a protected listener as a trusted private source. If isolation is unavailable, keep this node private. Never rely on client-supplied forwarding headers to establish private origin.
- **Reverse proxies.** Allow only `POST /v1/node-link/exchange` to the fixed upstream and preserve `application/octet-stream`. Disable redirects, caching, automatic request retries and body rewrites. Peers need no access to the management API at `/v1/node-links`. Request and response limits are 1 MiB and 8 MiB respectively, including the encrypted envelope.
- **Identity and backups.** Peers sign messages with Ed25519 and encrypt payloads with [HPKE](https://cryptography.io/en/50.0.2/hazmat/primitives/hpke/). Both nodes need HPKE support. The source lockfiles pin `cryptography==50.0.2`. Keep clocks synchronized. The allowed skew is 90 seconds and request IDs are retained for 300 seconds to reject replays. The upgrade includes incremental migration `0027_node_links`. After saving the local configuration, restrict access to `data_dir/node-identity.key`. Back it up and restore it with the matching node database as part of [deployment](deployment.md). Losing this key prevents recovery of the original identity. Never clone one identity onto a second independent Gate.
