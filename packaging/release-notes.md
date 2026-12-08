# Lingshu Gate 0.5.13

## English

0.5.13 refines the Console visual hierarchy, navigation ergonomics, authentication flow, and high-frequency governance pages for wide desktop viewports.

- **Visual hierarchy and collapsible single-screen navigation**: Improved light/dark surface contrast with a `1680px` centered content cap, a compact `56px` top bar, tighter sidebar spacing so all navigation items fit at `1600×900`, and a persisted `60px` icon-only collapsed rail toggle.
- **Redesigned authentication screen**: Replaced the bright full-bleed blue panel with an architectural grid brand panel, top-right theme/language controls, clearer input hints and disabled submit states, and Enter-to-submit form handling.
- **High-frequency Console page polish**: Grouped MCP configuration editor sections with aligned Chinese/English field widths, widened the tool-review `flags` column with status quick-filter pills and a select-all actionable button, and added a persisted card/list view switcher to the tool catalog.
- **Upgrade compatibility**: No new database migrations or runtime dependencies are added over 0.5.12. Includes all external HTTP auto-reconnect and `access_only` classification retention features from 0.5.12. Back up the database, configuration, and credential keys before upgrading.

[Configuration](https://github.com/zhigege666/Lingshu-Gate/blob/v0.5.13/docs/configuration.md) · [Release updates](https://github.com/zhigege666/Lingshu-Gate/blob/v0.5.13/docs/release-updates.md) · [Release verification](https://github.com/zhigege666/Lingshu-Gate/blob/v0.5.13/docs/releases.md)

## 简体中文

0.5.13 针对桌面宽屏重点优化控制台视觉层次、一屏可折叠导航、登录页体验以及高频治理页面的排版与交互效率。

- **视觉层次与可折叠一屏导航**：微调浅色/深色表面层级与边框对比度，主内容区增加 `1680px` 最大居中宽度；顶部栏收薄至 `56px`，侧栏在 `1600×900` 下实现一屏完整呈现，并新增可持久化的 `60px` 图标折叠模式。
- **登录页重构**：采用深灰蓝网格品牌面板替代高饱和大面积纯蓝背景，补全右上角主题/语言切换、输入提示与禁用态可读性，并支持回车提交表单。
- **高频治理页面交互优化**：MCP 配置编辑器拆分为结构化分组卡片并修正中文标签间距；工具审核页加宽状态标记列并新增状态快捷筛选与“全选待处理项”；工具目录新增可持久化的卡片/列表双视图切换。
- **升级兼容性**：相对 0.5.12 不新增数据库迁移或运行依赖，并完整包含 0.5.12 的外部 HTTP 自动重连与工具分类 `access_only` 保活能力。升级前仍请一致备份数据库、配置与凭据密钥。

[配置说明](https://github.com/zhigege666/Lingshu-Gate/blob/v0.5.13/docs/zh-CN/configuration.md) · [检查与安装更新](https://github.com/zhigege666/Lingshu-Gate/blob/v0.5.13/docs/zh-CN/release-updates.md) · [发行校验](https://github.com/zhigege666/Lingshu-Gate/blob/v0.5.13/docs/zh-CN/releases.md)
