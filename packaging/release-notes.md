# Lingshu Gate 0.5.18

## English

0.5.18 adds optional online and automatic updates for Docker and Unraid, fixes the Updates page and refreshes the Console.

- **Updates.** Compare the running and latest stable versions, select a check proxy and retry after an error. Gate clears stale results. With a dedicated Watchtower instance, a signed-in administrator can request an update or enable daily checks and installation. Automatic updates start off. Closing the Console does not stop them.
- **Host setup.** Use the official Docker Hub `latest` tag, one Gate container and a private, authenticated Watchtower 1.26.0 update endpoint. Only the host updater needs Docker access. The tag can change between check and pull. Keep digest-pinned, offline and local images on the manual upgrade path. Native packages retain their existing update launcher.
- **Console.** Collapse the sidebar, read the full running version in the account menu, filter linked nodes by status and copy the local fingerprint even when automatic clipboard access fails. Sign-in, the dashboard, tables and dark theme have updated styling.
- **Dependencies.** This release updates OpenTelemetry to 1.45.2, setuptools to 84.1.0, Vite to 8.3.7 and Rolldown to 1.2.18. The OTLP HTTP exporter ignores ambient client certificates and keeps malformed environment headers out of logs.
- **Upgrade and recovery.** Stop Gate and back up the database, full data directory, configuration, keys and host definition together. Start one Core. SQLite migration `0029_container_update` preserves the check proxy and adds an optional next check time. Restarting interrupts service. For rollback, restore the previous image or binary with its matching backup.
- **Verification and limits.** Tests use synthetic update responses and cover access control, release selection, scheduling, proxy failures and readiness. No live Docker or Unraid replacement was performed. HTTP 202 means accepted. The Console checks readiness and the target version for one minute. If still unconfirmed, inspect the running version, updater logs and registry before retrying.

[Update setup](https://github.com/zhigege666/Lingshu-Gate/blob/v0.5.18/docs/release-updates.md) · [Verification and rollback](https://github.com/zhigege666/Lingshu-Gate/blob/v0.5.18/docs/releases.md)

## 简体中文

0.5.18 为 Docker 和 Unraid 增加可选的在线升级和自动升级，修复版本更新页并调整控制台界面。

- **版本更新。** 对比运行版本和最新正式版，选择检查代理，失败后可重试并清除过期结果。接入专用 Watchtower 后，已登录的管理员可以手动请求升级，也可开启每日自动检查和安装。自动升级默认关闭，开启后关闭控制台仍会执行。
- **宿主配置。** 使用官方 Docker Hub 的 `latest` 标签和独立的 Watchtower 1.26.0，限制在单个 Gate 容器，接口只在私有网络内使用令牌认证。只有宿主更新器需要 Docker 权限。检查和拉取之间标签可能变化。固定摘要、离线和本地镜像继续手动升级。原生包沿用已有更新启动器。
- **控制台。** 侧栏支持折叠，账号菜单可查看完整运行版本。节点互联支持按状态筛选，剪贴板不可用时仍可手动复制完整指纹。调整登录、仪表盘、表格和暗色主题。
- **依赖。** OpenTelemetry 升至 1.45.2、setuptools 升至 84.1.0、Vite 升至 8.3.7、Rolldown 升至 1.2.18。OTLP HTTP 导出器不采用环境客户端证书，避免格式错误的环境请求头被写入日志。
- **升级和回退。** 停止 Gate，一致备份数据库、完整数据目录、配置、密钥和宿主定义。只启动一个 Core。SQLite 迁移 `0029_container_update` 保留已有检查代理，增加可为空的下次检查时间。重启会短暂停机。回退时恢复旧镜像或程序及其配套备份。
- **验证与限制。** 测试使用模拟升级回执，覆盖权限、正式版筛选、自动检查、代理失败和就绪核验。未在实际 Docker 或 Unraid 上替换容器。HTTP 202 仅表示已接单。控制台在一分钟内核对就绪状态和目标版本。未能确认时，先检查运行版本、更新器日志和镜像仓库，再决定是否重试。

[升级设置](https://github.com/zhigege666/Lingshu-Gate/blob/v0.5.18/docs/zh-CN/release-updates.md) · [发行校验与回退](https://github.com/zhigege666/Lingshu-Gate/blob/v0.5.18/docs/zh-CN/releases.md)
