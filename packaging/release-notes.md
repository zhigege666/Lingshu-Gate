# Lingshu Gate 0.5.12

## English

0.5.12 adds automatic reconnection and health probing for external Streamable HTTP MCP servers, introduces `access_only` preservation for published tool classifications, and prevents schema validation worker startup timeouts.

- **External HTTP auto-reconnect and health probing**: External `streamable_http` servers now support `restart_policy` (with `max_attempts: 0` for unlimited exponential-backoff retries) and `restart_policy.health_check` (`tools/list` probing) to recover automatically across downstream restarts or startup races without managing remote processes. Revoked private-origin trust and pending reconciliation guards remain non-retryable.
- **Non-disruptive tool classification updates (`access_only`)**: Published tools keep their `published` classification, reviewer attribution, and `reviewed_at` across routine `description`, `input_schema`, or `output_schema` updates when risk does not escalate, updating the fingerprint and recording `retained_change` evidence. Tool removal/reappearance, security-boundary changes, and risk escalations still require re-review.
- **Schema validation stability**: The schema validation worker runs through an isolated entry point to avoid subprocess initialization timeouts.
- **Upgrade compatibility**: No new database migrations or runtime dependencies are added over 0.5.11. Back up the database, configuration, and credential keys before upgrading.

[Configuration](https://github.com/zhigege666/Lingshu-Gate/blob/v0.5.12/docs/configuration.md) · [Release updates](https://github.com/zhigege666/Lingshu-Gate/blob/v0.5.12/docs/release-updates.md) · [Release verification](https://github.com/zhigege666/Lingshu-Gate/blob/v0.5.12/docs/releases.md)

## 简体中文

0.5.12 新增外部 Streamable HTTP MCP 服务的自动重连与健康探活支持，默认启用工具读写分类 `access_only` 保活策略，并修复了 Schema 校验子进程初始化超时问题。

- **外部 HTTP 自动重连与探活**：外部 `streamable_http` 服务支持配置 `restart_policy`（`max_attempts: 0` 支持持续指数退避重连）及周期性 `tools/list` 探活，可在下游服务重启或开机启动时序竞争后自动恢复连接，且不启停外部进程；私网信任撤销或待对账拦截等错误不会触发重试。
- **工具分类 `access_only` 保活**：已发布工具在仅发生常规 `description`、`input_schema` 或 `output_schema` 演进且无风险升级时，保留 `published` 状态与原审核归属，自动刷新指纹并记录 `retained_change` 审计证据；工具移除/重现、安全边界字段变动或风险升级仍严格失效并要求复核。
- **Schema 校验稳定性**：Schema 校验子进程改用独立入口，避免全应用加载导致的初始化超时。
- **升级兼容性**：相对 0.5.11 不新增数据库迁移或运行依赖。升级前仍请一致备份数据库、配置与凭据密钥。

[配置说明](https://github.com/zhigege666/Lingshu-Gate/blob/v0.5.12/docs/zh-CN/configuration.md) · [检查与安装更新](https://github.com/zhigege666/Lingshu-Gate/blob/v0.5.12/docs/zh-CN/release-updates.md) · [发行校验](https://github.com/zhigege666/Lingshu-Gate/blob/v0.5.12/docs/zh-CN/releases.md)
