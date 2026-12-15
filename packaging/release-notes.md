# Lingshu Gate 0.5.15

## English

### Node links

Connect a client to one Gate to use its local tools and MCP services shared by other Gates. Any Gate can serve as the entry point. Users need an account only on their entry node.

- **Pair directly.** Administrators verify fingerprints and addresses on both ends. Each provider selects the services and tools it shares. Pairing alone grants no access, and imported tools cannot be shared onward.
- **Choose routes.** Gate prefers a same-area LAN, followed by the overlay network. Public HTTPS and relay routes require both nodes to opt in. A service marked **Private only** stays off those routes. A call with an unknown outcome is never automatically replayed.
- **Keep existing authorization controls.** The entry administrator grants access to local users. Users select local and remote services in **My authorizations**. Older API tokens that follow account permissions remain local-only. Use an independent scope for remote services. Remote calls do not support `fileRef`.
- **Upgrade and back up each node.** Upgrade both ends before pairing. SQLite migration `0027_node_links` leaves sharing off. After saving the node identity, protect `data_dir/node-identity.key` and back it up with that node's database and configuration. Restore each identity only on its own node.

### Reliability and validation

This release reduces repeated path resolution when refreshing large catalogs, improves Windows file locking and tool cache handling, and rejects unsafe archive names and packaging directory junctions. Local regression covered two linked Gates, revoked shares and catalog refreshes with 5,000 instances and 50,000 tools. Verify routing and firewall rules on each deployment, especially behind a reverse proxy or NAT.

[Node links](https://github.com/zhigege666/Lingshu-Gate/blob/v0.5.15/docs/node-links.md) · [My authorizations](https://github.com/zhigege666/Lingshu-Gate/blob/v0.5.15/docs/my-authorizations.md) · [Upgrade and verification](https://github.com/zhigege666/Lingshu-Gate/blob/v0.5.15/docs/releases.md)

## 简体中文

### 节点互联

客户端只连接一台 Gate，就能使用本地工具和其他 Gate 共享的 MCP 服务。任意 Gate 都能作为入口，用户只需在入口节点拥有账号。

- **直接配对。** 两端管理员核对指纹与地址，由提供方选择共享的服务和工具。配对本身不授予权限，接收方不能再次转发导入的工具。
- **选择线路。** 优先使用同区域局域网，其次使用组网。公网 HTTPS 和中继需双方明确启用，标为「仅私网」的服务不会走这两类线路。调用结果不确定时，Gate 不会自动重放请求。
- **沿用现有授权。** 入口管理员给本机用户分配权限。用户在「我的授权」中为客户端选择本地和远程服务。旧版跟随账号权限的 API 令牌仍只访问本地服务。访问远程服务需使用独立范围，远程调用暂不支持 `fileRef`。
- **逐台升级和备份。** 两端升级后再配对。SQLite 迁移 `0027_node_links` 默认不开放共享。首次保存节点身份后，请保护 `data_dir/node-identity.key`，将其与该节点的数据库和配置配套备份。各节点只恢复自己的身份。

### 稳定性与验证

本版减少了大型目录刷新时的重复路径解析，改进了 Windows 文件锁和工具缓存处理，同时加强归档文件名检查，打包时拒绝目录联接。本地回归覆盖双节点互联、撤销共享和 5,000 个实例、50,000 个工具的目录刷新。部署时请逐台核对路由和防火墙，尤其注意反向代理或 NAT 对来源地址的影响。

[节点互联](https://github.com/zhigege666/Lingshu-Gate/blob/v0.5.15/docs/zh-CN/node-links.md) · [我的授权](https://github.com/zhigege666/Lingshu-Gate/blob/v0.5.15/docs/zh-CN/my-authorizations.md) · [升级与发行校验](https://github.com/zhigege666/Lingshu-Gate/blob/v0.5.15/docs/zh-CN/releases.md)
