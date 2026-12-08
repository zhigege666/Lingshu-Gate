# Lingshu Gate 0.5.14

## English

0.5.14 adds configurable API token recovery and simplifies MCP client configuration.

- **Recover your token**: Token recovery is enabled by default and can be switched off in System settings. New API tokens retain hash-based authentication and are also stored encrypted for recovery. Only the token owner's active Console session can retrieve an active token; token lists remain masked.
- **Copy client configuration**: Copy a complete configuration when creating a token or open client settings from its authorization details. Older tokens stored only as hashes cannot be recovered automatically; their owner can verify and bind a known original token, or create a new one.
- **Disabling and auditing**: Disabling blocks recovery and does not save recoverable copies of subsequently created tokens. Existing ciphertext is retained for re-enabling. Changes, binding and successful recovery are audited without token values.
- **Upgrade and backup**: SQLite migration `0026_gate_token_recovery` adds the recovery tables. Protect and back up `data_dir/api-token-recovery.key` together with the database; a lost key cannot recover existing ciphertext. No new runtime dependency is added.

[My authorizations](https://github.com/zhigege666/Lingshu-Gate/blob/v0.5.14/docs/my-authorizations.md) · [Release updates](https://github.com/zhigege666/Lingshu-Gate/blob/v0.5.14/docs/release-updates.md) · [Release verification](https://github.com/zhigege666/Lingshu-Gate/blob/v0.5.14/docs/releases.md)

## 简体中文

0.5.14 新增可配置的 API 令牌回显，并简化 MCP 客户端配置。

- **本人回显令牌**：系统设置中默认开启令牌回显，也可关闭。新 API 令牌继续使用摘要认证，同时加密保存可恢复副本；只有令牌所属账号的有效 Console 会话可取回有效令牌，列表仍不返回明文。
- **复制客户端配置**：创建令牌时可复制完整配置，也可从对应授权详情进入客户端设置。仅保存摘要的旧令牌无法自动还原；本人可验证并补录已知原令牌，或新建令牌。
- **关闭与审计**：关闭后禁止取回，关闭期间新建的令牌不保存可恢复副本；已有密文保留，以便重新开启后使用。策略变更、补录及成功回显均记录不含令牌值的审计。
- **升级与备份**：SQLite 迁移 `0026_gate_token_recovery` 新增回显相关表。请保护 `data_dir/api-token-recovery.key` 并与数据库一同备份；密钥丢失后无法解密已有副本。本版不新增运行依赖。

[我的授权](https://github.com/zhigege666/Lingshu-Gate/blob/v0.5.14/docs/zh-CN/my-authorizations.md) · [检查与安装更新](https://github.com/zhigege666/Lingshu-Gate/blob/v0.5.14/docs/zh-CN/release-updates.md) · [发行校验](https://github.com/zhigege666/Lingshu-Gate/blob/v0.5.14/docs/zh-CN/releases.md)
