# Lingshu Gate 0.5.17

## English

0.5.17 adds a private skill library, reorganizes the Console and reduces credential exposure in invocation records and transport logs.

- **Personal cloud skills.** Upload a `SKILL.md`, folder or ZIP. Review the scan, publish an immutable version and assign it to individual business authorizations. Both discovery modes on `/mcp` offer `gate_skill_search` and `gate_skill_read` only when a selected skill is readable. Access covers all files and follows the published version. Gate never runs package scripts. The management endpoint does not distribute skills.
- **Client authorizations.** The Console groups pages under Workspace, Services & administration and Operations. Find Skills and Client authorizations in Workspace. Check the client’s identity before confirming. Browsing clients uses no write tickets. Changing an external grant’s Client ID clears its skill assignments. If its tool scope becomes invalid, you can still revoke a skill that remains readable. Owner-confirmed live tool changes stay within each token’s existing OAuth scopes. Refreshing the client cache is separate from OAuth authorization.
- **Recording privacy.** Gate masks credential echoes in nested JSON, labelled text and HTML. Invocation records summarize downstream MCP error results and console output. Transport debug logs use protocol summaries. Live tool responses and historical records remain unchanged. Keep metadata-only recording enabled unless you have reviewed the data. Filtering cannot identify every unlabelled secret.
- **Windows exports.** Relative symlinks with forward slashes remain readable after a network artifact export.
- **Upgrade and rollback.** Stop Gate and back up the database, full data directory, configuration and keys together. SQLite migration `0028_skills` starts with no skill assignments. To roll back, restore the previous application with its matching pre-upgrade backup and reconcile later changes before restoring access.
- **Verification and limits.** Regression cases cover archive validation, both discovery modes, version changes, revocation and redaction with synthetic data. After upgrading, check the running version and test a grant, a read and a revoked read with your client. Clients may cache descriptions or skip automatic skill selection. Revocation cannot recall content already delivered.

[Personal cloud skills](https://github.com/zhigege666/Lingshu-Gate/blob/v0.5.17/docs/skills.md) · [Client authorizations](https://github.com/zhigege666/Lingshu-Gate/blob/v0.5.17/docs/my-authorizations.md) · [Invocation recording](https://github.com/zhigege666/Lingshu-Gate/blob/v0.5.17/docs/invocation-recording.md) · [Release verification](https://github.com/zhigege666/Lingshu-Gate/blob/v0.5.17/docs/releases.md)

## 简体中文

0.5.17 新增个人云端 Skills，调整控制台导航分组，并减少调用记录和传输日志中的凭据暴露。

- **个人云端 Skills。** 上传 `SKILL.md`、文件夹或 ZIP，核对扫描结果，发布不可变版本，再逐条选择业务授权。存在已勾选且可读的技能时，`/mcp` 的两种发现模式都会提供 `gate_skill_search` 和 `gate_skill_read`。读取权限覆盖全部文件，跟随当前发布版本。Gate 不执行包内脚本，管理入口不分发技能。
- **客户端授权。** 控制台按「工作台」「服务与管理」「运行」分组，Skills 和「客户端授权」都在「工作台」。确认前可核对客户端身份，浏览客户端列表不消耗写入票据。更改外部授权的 Client ID 会清空关联的 Skills。普通工具范围失效后，仍可单独撤销可读的技能。持有人确认的实时工具变更仍受每枚令牌既有 OAuth 范围限制。刷新客户端缓存与 OAuth 授权相互独立。
- **记录脱敏。** Gate 对嵌套 JSON、带标签文本和 HTML 中的凭据回显脱敏。下游 MCP 错误结果和控制台工具输出在调用记录中改用摘要，传输调试日志使用协议摘要。实时工具回执和历史记录保持不变。过滤无法识别所有无标签秘密，未评估数据前请保留默认的仅元数据模式。
- **Windows 导出。** 联网构建产物导出后，目标路径含正斜杠的相对符号链接可正常读取。
- **升级与回退。** 停止 Gate，一致备份数据库、完整数据目录、配置和密钥。SQLite 迁移 `0028_skills` 默认不分配任何技能。回退时恢复旧版程序及其配套的升级前备份，重新开放访问前核对备份之后的变更。
- **验证与限制。** 回归用例使用合成数据覆盖归档校验、两种发现模式、版本切换、撤销和脱敏。升级后请核对运行版本，用实际客户端验证授权、读取和撤销后拒绝读取。客户端可能缓存描述，也可能不会自动选用技能。撤销无法收回已交付的内容。

[个人云端 Skills](https://github.com/zhigege666/Lingshu-Gate/blob/v0.5.17/docs/zh-CN/skills.md) · [客户端授权](https://github.com/zhigege666/Lingshu-Gate/blob/v0.5.17/docs/zh-CN/my-authorizations.md) · [调用内容记录](https://github.com/zhigege666/Lingshu-Gate/blob/v0.5.17/docs/zh-CN/invocation-recording.md) · [发行校验](https://github.com/zhigege666/Lingshu-Gate/blob/v0.5.17/docs/zh-CN/releases.md)
