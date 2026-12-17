# Lingshu Gate 0.5.16

## English

0.5.16 streamlines Console workflows, adds bulk continuous OAuth consent presets, and polishes full-site interaction and responsive styling.

- **OAuth consent bulk continuous authorization**: Add one-click read-only and read-and-write continuous authorization presets across eligible MCP services on the OAuth consent page, with synchronized write-scope warnings, inline status filtering, and clearer selected-tool feedback. Owner-confirmed authorization and live tool changes remain within each token's existing OAuth scopes; client cache refresh remains separate from OAuth authorization.
- **Streamlined operational workflows**: Add direct configuration-and-deploy modal shortcuts from Builds, optional Save + Apply + Start flow in Configs, copy-and-skip-confirmation ergonomics for one-time credentials/tokens, combined Save URLs & Generate Signing Key actions in OAuth Infrastructure, pending-classification jump cues in Servers, and a unified "All authorized tools" filter in External Identity Grants.
- **Console UX, accessibility and responsive styling**: Synchronize sticky table column backgrounds across hover, selection and keyboard focus states; replace hardcoded highlight/avatar/warning colors with semantic theme tokens; stack rigid two-column forms and key-value lists cleanly on narrow viewports; wrap dashboard attention summaries on small screens; and unify External Connections form rows onto `.gate-form-row`.
- **Upgrade and boundaries**: Frontend-only Console and OAuth UI release. No new runtime dependency, configuration key, or SQLite database migration is added over 0.5.15.

[My authorizations](https://github.com/zhigege666/Lingshu-Gate/blob/v0.5.16/docs/my-authorizations.md) · [Release updates](https://github.com/zhigege666/Lingshu-Gate/blob/v0.5.16/docs/release-updates.md) · [Release verification](https://github.com/zhigege666/Lingshu-Gate/blob/v0.5.16/docs/releases.md)

## 简体中文

0.5.16 优化控制台高频操作流程，新增 OAuth 授权页批量持续授权预设，并完善全站交互与响应式样式。

- **OAuth 授权页批量持续授权**：在 OAuth 同意页新增“全部持续授权（只读 / 读写）”一键预设，配套写权限风险提示、内联状态筛选与已选工具反馈。由持有人确认的授权及实时工具变更仍受限于令牌既有 OAuth 范围；客户端缓存刷新与 OAuth 授权保持相互独立。
- **精简高频运维流程**：构建记录支持一键弹出配置并部署，配置编辑支持可选“保存并应用启动”，一次性凭据/令牌支持复制后快速完成确认，OAuth 基础设施提供保存地址并生成签名密钥快捷路径，服务详情增加待分类工具直达提示，外部身份授权新增“全部已获准工具”统一筛选。
- **全站交互、无障碍与响应式样式**：修复表格右侧固定列在悬停、选中与键盘聚焦时的背景断层；将结果高亮、顶栏头像、过期会话提示与运行模式标签统一至语义主题 Token；优化 OAuth、业务凭据、日志筛选、网络设置与仪表盘提醒条的窄屏换行与单列排布；将外部连接表单项收口到全局 `.gate-form-row`。
- **升级与边界**：本版为 Console 与 OAuth 前端交互及样式更新，相对 0.5.15 不新增运行依赖、配置项或 SQLite 数据库迁移。

[我的授权](https://github.com/zhigege666/Lingshu-Gate/blob/v0.5.16/docs/zh-CN/my-authorizations.md) · [检查与安装更新](https://github.com/zhigege666/Lingshu-Gate/blob/v0.5.16/docs/zh-CN/release-updates.md) · [发行校验](https://github.com/zhigege666/Lingshu-Gate/blob/v0.5.16/docs/zh-CN/releases.md)
