# 发行产物

[English](../releases.md) · [文档索引](README.md)

Lingshu Gate 发行自动化会生成可直接运行的原生包、Docker Compose 部署包，以及只在 Tag 发行提供的 Core 离线镜像。每个已发布资产都由 `SHA256SUMS` 和仓库 Build Provenance Attestation 覆盖。

当前源码版本为 `0.5.18`。本版增加可选的[容器升级](release-updates.md)，改进控制台并更新遥测导出器。运行时、Python 元数据、CLI 和归档名称统一使用 `src/lingshu_gate/_version.py`。参见[双语发行说明](../../packaging/release-notes.md)和[配置说明](configuration.md)。

## 升级到 0.5.18

停止 Gate，对数据库、完整数据目录、配置和密钥做[一致备份](deployment.md#备份)。只启动一个 Core。SQLite 迁移 `0029_container_update` 在更新设置中增加可为空的下次检查时间，保留已有代理，自动升级默认关闭。核对 `/readyz` 和账号菜单中的运行版本。如需回退，恢复旧镜像或程序及其配套备份。跨版本升级时一并核对下方尚未应用的迁移。

## 升级到 0.5.17

1. 检查已注册工具是否与 [MCP 网关](mcp-gateway.md)保留的 `gate_skill_search`、`gate_skill_read` 重名。停止 Gate，对 SQLite 数据库、完整数据目录、配置和密钥做[一致备份](deployment.md#备份)。记录旧版本及其镜像摘要或原生包，按私有数据要求保护备份。
2. 只启动一个 Core。迁移 `0028_skills` 为技能、版本、文件和授权关联创建空表，现有授权默认不分配技能。此后上传的文件和历史版本会进入数据库及其备份。
3. 核对就绪状态与运行版本。用示例技能和专用业务授权，检查两个技能工具只在勾选后出现，撤销后下一次读取会被拒绝。客户端可能需要刷新缓存才能更新描述。
4. 如需回退，停止 Core，保留故障现场，恢复旧版程序及其配套的升级前备份。重新开放访问前，核对备份之后的授权、撤销和上传记录。旧版缺少技能权限控制和本版新增的日志脱敏。

此前尚未应用的迁移包括 `0027_node_links`、`0026_gate_token_recovery`、`0025_gate_release_updates` 和 `0024_business_credentials`。从 0.5.0 之前升级时还包括 `0022_tool_preferences` 和 `0023_tool_argument_policy`。创建可恢复令牌后，应将 `<data-dir>/api-token-recovery.key` 纳入备份。应一致备份数据库、配置和全部凭据密钥。业务账号密文保存在 Gate 数据库中，对应密钥为 `<data-dir>/business-credentials/credential.key`，开始使用业务凭据后必须纳入备份。远端浏览器密码库有独立的密钥与生命周期。0.5.0 之前的二进制不执行参数策略，0.5.2 之前的二进制不执行受管浏览器限制。专用实例要求、目标兼容性检查和独立清理操作见[业务凭据指南](business-credentials.md)。

当前源码控制台还包含卡片式工具目录，支持按具体 MCP 部署筛选、展示实际读写要求，并将选中工具带入调用编辑器。工具发现新增当前请求的 `metadata.gate_access` 展示快照，详见[运维指南](operations.md#工具目录)。策略、发现偏好与业务账号存储均适用上述一致备份要求。

## 互联节点的升级与回退

各参与节点升级后再配对。迁移 `0027_node_links` 只创建空表，默认不共享服务。首次保存节点身份后，备份范围应包括本机的 `<data-dir>/node-identity.key`。每个节点应独立备份。回退前先停用互联，并使用升级前配套的程序、数据库、配置和密钥恢复，避免混用不同时间的授权状态。

## 源码发布重入校验

发布 Job 从其检出的源码准备标题和双语发行说明，并包含精确容器 Digest 与 Docker Hub 镜像引用。已有的不可变 Release 和新建 Release 都必须匹配该标题与完整正文，仅规范化末尾换行。仍要求精确的十一项资产集合及每项资产的字节一致。

全部资产的 Provenance 校验前置于容器提升、镜像同步、签名与 Release 创建。校验要求仓库、工作流证书身份、精确签名方及源码修订、源码 Tag、托管 Runner 和受信时间戳，见 [GitHub CLI 校验选项](https://cli.github.com/manual/gh_attestation_verify)。已有不可变 Release 使用其原有证明完成校验；其发布 Job 跳过容器提升、Registry 登录、镜像同步、签名、新增证明、Release 创建及稳定版 `latest` 更新。

这些源码变更从已审查的历史恢复工作中提取，未带入固定 v0.4.5 源码覆盖入口，这些重入校验不修改已发布 Tag、Release。合成回归测试覆盖正文不匹配、精确资产字节、证明失败和时间戳拒绝，不代表一次新的正式发布。

## 0.3.1 安全与发行恢复

此源码要求 PyJWT 最低为 2.14.0，并将其锁定到 2.15.1，包含 CVE-2026-102268 的修复。pip 依赖导出文件从同一份 uv 锁文件重新生成。既有仅 RS256 的验证规则以及默认关闭的外部认证保持不变。

失败的 `v0.3.0` Tag 保留在原修订。修正后的源码使用新的 `v0.3.1` Tag；版本变更或创建 Tag 本身不代表发行资产已通过验证或完成发布。

## 产物矩阵

既有恢复行为：外部 HTTP 工具调用遇到 MCP 会话过期时，重新握手并发现工具一次。仅已发布为只读且工具定义未变化的调用自动重试一次，其余调用返回可操作的结构化错误；恢复失败会反映在运行状态和健康状态中。本能力由请求触发，不定时探活或重启外部进程，需要部署更新后的源码才生效。

| 目标 | 资产 | 构建架构 |
|---|---|---|
| Linux x86-64 | `lingshu-gate-v<version>-linux-x86_64.tar.gz` | Ubuntu x86-64 |
| Linux ARM64 | `lingshu-gate-v<version>-linux-aarch64.tar.gz` | Ubuntu ARM64 |
| Windows x86-64 | `lingshu-gate-v<version>-windows-x86_64.zip` | Windows x86-64 |
| macOS x86-64 | `lingshu-gate-v<version>-macos-x86_64.tar.gz` | macOS Intel |
| macOS ARM64 | `lingshu-gate-v<version>-macos-arm64.tar.gz` | macOS Apple Silicon |
| Docker Compose | `lingshu-gate-v<version>-docker-compose.tar.gz` | 与平台无关的部署文件 |
| 离线 Core amd64 | `lingshu-gate-v<version>-docker-core-linux-amd64.tar.gz` | 仅 Tag 发行 |
| 离线 Core arm64 | `lingshu-gate-v<version>-docker-core-linux-arm64.tar.gz` | 仅 Tag 发行 |
| 应用 SBOM | `lingshu-gate-v<version>-application-sbom.spdx.json` | 仅 Tag 发行 |
| 容器镜像引用 | `lingshu-gate-v<version>-container-image.txt` | 仅 Tag 发行；记录发布镜像的精确 Digest |

不要在不同操作系统或 CPU 架构上运行不匹配的归档。

## MCP 协议兼容

Gate 在同一 `/mcp` 入口支持 `initialize` 和 `2026-07-28` 发现流程。客户端与下游连接分别选择协议版本，既有 Bearer Token、授权和外部数据目录保持不变。详见[连接契约](mcp-gateway.md#连接契约)。

下游 HTTP 和 stdio 在省略 `transport.protocol_version` 或设置为 `auto` 时自动协商：优先使用 `2026-07-28`，仅在明确的协议拒绝后尝试初始化。显式的 `2025-03-26`、`2025-06-18`、`2025-11-25` 或 `2026-07-28` 指定起始协议并关闭发现回退，初始化仍可协商其他受支持版本。下游 stdio 另支持 `2024-11-05`。这些规则统一应用于已配置的服务，无需改写 Manifest。

## 原生包内容

切换可执行文件时，应保留服务环境、配置目录、数据目录及凭据密钥。自行构建升级时，应核对 `BUILD-INFO.json` 的源码版本、验证两条协议路径，并保留旧包用于回退。包含未提交修改的自行构建包，应在基准版本旁记录实际源码清单与摘要；仅用提交号不能识别该包。

Console 包含由 `web/package-lock.json` 锁定的 Ant Design 及其图标库，仍作为静态客户端由 Gate 提供，发行包不需要额外的前端应用服务器。打包 Console 更新前，应核对服务目录、详情分区加载、深浅主题、中英文文案及既有权限控制，并在生成的发行清单中包含新增前端依赖的许可证。

每个原生归档包含一个顶层目录，以及：

- `lingshu-gate` 可执行文件（Windows 为 `lingshu-gate.exe`）和捆绑运行文件；
- `start.sh` 或 `start.cmd`；
- `lingshu-gate.env.example`；
- 空的 `data`、`config/mcp.d` 和 `workspace` 目录；
- 配对 README、更新记录及安全说明，公开 `docs/` 和 `examples/` 目录、中英文发行摘要及 Project Delivery Skill；
- `LICENSE`、`NOTICE` 和 `THIRD_PARTY_NOTICES.md`；
- 使用 SPDX 2.3 的 `SBOM.spdx.json`，覆盖捆绑的 Python Runtime 和 Console 生产依赖闭包；
- `BUILD-INFO.json`，包括版本、Target、Source Revision、规范化构建时间、Builder 版本和文件摘要 Manifest。

启动器会选择包内可写目录，再启动 Gate。直接使用可执行文件时，遵循常规 `LINGSHU_GATE_*` 配置。

该包只包含 Gate 应用运行时，不包含所有下游项目工具链。受管项目所需的解释器、包管理器和容器引擎必须在宿主可用；确认执行前先运行预检。

SBOM 是清单，不是漏洞结论。应根据部署环境使用的安全策略和 Advisory 数据进行评估。

## 校验下载

解压前，把选定资产和 `SHA256SUMS` 下载到同一目录。

Linux：

```bash
asset='lingshu-gate-v<version>-linux-x86_64.tar.gz'
awk -v asset="$asset" '$2 == asset {print; n++} END {if (n != 1) exit 1}' SHA256SUMS > SHA256SUMS.selected &&
sha256sum --check SHA256SUMS.selected
```

macOS：

```bash
asset='lingshu-gate-v<version>-macos-arm64.tar.gz'
awk -v asset="$asset" '$2 == asset {print; n++} END {if (n != 1) exit 1}' SHA256SUMS > SHA256SUMS.selected &&
shasum --algorithm 256 --check SHA256SUMS.selected
```

Windows PowerShell：

```powershell
$Asset = "lingshu-gate-v<version>-windows-x86_64.zip"
$Lines = @(Get-Content SHA256SUMS | Where-Object { $_ -match "  $([Regex]::Escape($Asset))$" })
if ($Lines.Count -ne 1) { throw "Expected exactly one checksum entry" }
$Expected = ($Lines[0] -split "\s+")[0].ToLowerInvariant()
$Actual = (Get-FileHash -Algorithm SHA256 $Asset).Hash.ToLowerInvariant()
if ($Actual -ne $Expected) { throw "Checksum mismatch" }
```

准确匹配文件名可以避免校验到另一个资产的摘要。条目缺失、重复或不匹配都必须失败；校验失败时不得继续解压。

作为额外来源校验，使用当前 GitHub CLI：

```bash
gh attestation verify <asset> --repo zhigege666/Lingshu-Gate
gh attestation verify SHA256SUMS --repo zhigege666/Lingshu-Gate
```

Checksum 校验证明字节与发行 Manifest 一致；Attestation 校验把资产绑定到仓库工作流身份。生产部署应同时使用两者。

## 启动原生包

成功校验后：

```bash
tar -xzf lingshu-gate-v<version>-linux-x86_64.tar.gz
cd lingshu-gate-v<version>-linux-x86_64
./start.sh
```

Windows：

```powershell
$Destination = "release"
Expand-Archive -Path lingshu-gate-v<version>-windows-x86_64.zip -DestinationPath $Destination
Set-Location "$Destination\lingshu-gate-v<version>-windows-x86_64"
.\start.cmd
```

打开 <http://127.0.0.1:8000/>，从包内 `data/initial-admin-credentials.json` 读取一次性凭据，登录并立即修改密码。修改后该自动生成文件会被删除，旧会话失效，请用新密码重新登录。先阅读包型专用的 `README.md` 或 `README.zh-CN.md`；完整安装路径见[开始使用](getting-started.md)。

工作流不执行平台 Code Signing 或 macOS Notarization，因此操作系统可能显示信誉提示。请校验 Checksum 和 Attestation，检查发行记录，并遵循组织批准的执行策略；不要关闭系统级保护。

## Compose 包

校验并解压后，首次本机试用先阅读包内 `README.md` 或 `README.zh-CN.md`。把 `.env.quickstart.example` 复制为 `.env.quickstart`，使用已发布镜像，无须在本机构建：

```bash
cp .env.quickstart.example .env.quickstart
docker compose --env-file .env.quickstart -f compose.quickstart.yaml up -d --no-build --wait --wait-timeout 120
```

试用只监听本机回环地址，保留登录认证，并为本机 HTTP 使用非 Secure Cookie。初始凭据读取、改密、演示工具和停止步骤都在包内首页。已有数据卷不会被启动命令删除；生产和离线部署使用各自的配置文件。

生产部署按以下步骤配置 HTTPS：

1. 阅读包内 `DEPLOYMENT.md` 或 `DEPLOYMENT.zh-CN.md`；
2. 把 `.env.example` 复制为 `.env`；
3. 设置固定 Digest 的 `LINGSHU_GATE_IMAGE`；
4. 配置 `LINGSHU_GATE_BOOTSTRAP_ADMIN_USERNAME` 和受保护的 `LINGSHU_GATE_BOOTSTRAP_PASSWORD_FILE`；
5. 复核 Workspace 和 Proxy 值；
6. 运行 `docker compose config --quiet`；
7. 启动 Core 服务并校验 `/readyz`。

Compose 包包含该发行使用的 `SBOM.spdx.json`、`BUILD-INFO.json`、法律文件和文档。

## 离线 Core 镜像

Tag 发行会在 `lingshu-gate-v<version>-container-image.txt` 中记录已提升 Registry 镜像的精确引用与 Digest，也可以在不从 Registry 拉取镜像的情况下部署：

```bash
gunzip -c lingshu-gate-v<version>-docker-core-linux-amd64.tar.gz | docker load
```

加载后的 Tag 为：

```text
ghcr.io/zhigege666/lingshu-gate:<version>-amd64-offline
```

ARM64 使用 `arm64` 资产和 Tag。让 `LINGSHU_GATE_IMAGE` 指向加载后的 Tag，并把归档 Checksum 和 Attestation 结果保留在部署记录中。校验并保留 `lingshu-gate-v<version>-application-sbom.spdx.json`，作为 Gate 应用依赖清单。它覆盖 Python 应用运行依赖闭包和捆绑 Console 的生产依赖，不覆盖操作系统或容器层；已发布容器的镜像级 SBOM 由其 Container Attestation 提供。

## 自动化行为

仅在 Tag 上运行的容器、离线镜像和发布任务，均在执行发行脚本前显式安装固定版本的发行 Python 环境。失败的发行 Tag 保留；修复后的源码使用新版本发布，不移动旧 Tag。

`v0.2.1` Tag 指向因历史身份检查而发行失败的修订。恢复源码使用 `0.2.2`，合并到
`main` 后启动新的校验和发布。重跑旧 Tag 仍会检查其原始源码；不会移动或删除旧 Tag。
精确限定的历史例外详见[开发指南](local-development.md#身份检查)。

配置 Actions Secret `RELEASE_SETTINGS_TOKEN`，使用仅限本仓库、具备 **Administration: read-only** 权限的 GitHub fine-grained token。不可变发行设置接口要求此权限，默认 `GITHUB_TOKEN` 无法提供。此令牌仅用于读取该设置；创建 Tag 和触发工作流仍使用 `GITHUB_TOKEN`。凭据缺失、访问被拒绝或未启用不可变发行都会在创建 Tag 前终止发布。

发行工作流在影响版本、依赖、打包、启动入口/运行环境、身份策略或发行工作流的 Pull Request、手动触发和 `v*` Tag 上运行。普通 UI 和 README 修改使用统一 CI，不启动原生打包矩阵。打包 PR 在统一 CI 之外运行针对性的发行测试；正式发行保留独立完整源码校验，并在五个目标平台重新构建。独立的 **Publish release** 工作流是正式发行的仓库批准入口，会检查每次推送到 `main` 的提交，同时保留从 `main` 输入精确 `v<version>` Tag 的手动触发入口。

对于 `main` 推送，工作流分别解析此次推送 `before` 和 `after` 修订中唯一版本来源 `src/lingshu_gate/_version.py` 的值，只有版本发生变化才开始发布；普通提交和仅修改注释都不会发布。例如，明确将版本从 `0.2.0` 改为 `0.2.1`，会在此次推送的精确 `after` 修订上创建 `v0.2.1`。工作流不会自动递增版本号。合并自动化改动时，如果源码版本不变，不会补发 `v0.2.0`。

两个入口都会校验源码版本，确认发布凭据齐备且仓库已启用 Release immutability，在选定的精确 `main` 修订上创建或验证不可移动的 Tag，再明确以已验证的 Tag 触发 `release.yml`。版本不合法、推送基准缺失或无法验证、已有 Tag 指向其他修订、凭据缺失或未启用不可变发行，都会终止发布。Tag 发行仍执行既有的全部打包、测试、Attestation 和镜像仓库发布检查。

失败后，优先重跑原来的 **Publish release** 运行，保留其 `before` 修订和源码 SHA；或重跑已有 **Release artifacts** 运行中失败的 Job。手动触发 **Publish release** 仍须匹配所选 `main` 修订及其源码版本：如果 Tag 已创建且 `main` 已前进，从最新 `main` 手动触发旧 Tag 会被正确拒绝。修复源码须使用新版本；后续版本不变的推送不会自动重试失败的发行。同一提交上的同一 Tag 可以再次执行，但仍受既有的不可变 Release 和资产校验约束。这不保证发布恰好执行一次，也不会为重试而移动已有 Tag。

**Publish release** 入口工作流和 `release.yml` 中的镜像仓库发布 Job 均使用 `queue: max`。每个并发组最多允许 100 个待运行项；队列满时 GitHub 会取消新增项，对应发行需要人工恢复。详见 [GitHub 并发限制](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency)。

独立的 **Container images** 工作流只负责验证。推送到 `main`、Pull Request 和手动运行可以构建并扫描 Core 镜像，但该工作流不会登录镜像仓库，也不会推送任何镜像。镜像发布只保留在 `release.yml` 的已验证 Tag 链路中。

- Pull Request 和分支级手动运行会构建并冒烟测试原生矩阵和 Compose 包，再上传短期 Workflow Artifact；
- Tag 必须与 `src/lingshu_gate/_version.py` 中的版本完全一致；
- Tag 运行还会从已验证的容器 Payload 导出 Core 离线镜像、构建应用 SPDX SBOM，汇总无文件名冲突的资产目录，重新生成聚合 `SHA256SUMS`，为每个资产生成 Attestation，并创建 GitHub Release；
- 如果该 Tag 的 Release 已存在，工作流要求其不可变、不是 Draft、资产名称集合完全一致且内容逐字节一致，随后保持其不变；Release 可变或资产缺失、陈旧、内容不同都会使运行失败；
- 新建 Release 后，工作流会立即重新读取并要求其不可变、资产完整且与已验证的本地资产逐字节一致；创建发行 Tag 前，请先启用 **Settings > Releases > Enable release immutability**；
- 原生包使用 PyInstaller `6.22.3` 在目标操作系统和架构上构建；
- 打包前基于 Lock File 构建 Console 资产和冻结的 Python 依赖；
- 发布前校验归档路径、时间戳、Mode、Symlink、必需声明、Checksum、SBOM 结构和启动行为。

Pull Request 构建成功不等于已经发布。只有匹配且通过验证的 Tag 才会产生 Release 记录。

## 版本与发行检查清单

将版本变更合并到 `main` 或手动开始发布前：

1. 更新单一版本来源和面向用户的发行说明；
2. 运行后端、Console、身份、打包和容器检查；
3. 确认 `LICENSE`、`NOTICE` 和 `THIRD_PARTY_NOTICES.md` 为最新状态；
4. 确认英文与简体中文文档匹配产物行为；
5. 在首次创建 Release 前，为仓库启用 GitHub Release immutability；
6. 将版本变更合并到 `main`，自动启动 **Publish release**；工作流会在不移动已有 Ref 的前提下创建或验证 Tag，然后启动已验证的 Tag 发行；失败时按上面的恢复规则处理；
7. 等待全部矩阵 Job 和发布步骤完成；
8. 独立下载并校验至少一个原生归档、Compose 包、`SHA256SUMS` 及其 Attestation；
9. 校验已发布容器摘要和 Release 链接。

工作流不会更新或删除任何已有 Release 或资产。如果首次创建中断并留下 Draft，或此前未启用 Release immutability，请先人工处置该失败 Release，再重试。

发行说明应使用中性语言描述当前行为和运维影响。

## Docker Hub 镜像同步

Tag 发行还会把已验证的 Core 镜像发布到 `docker.io/<DOCKERHUB_USERNAME>/lingshu-gate:<version>`，支持 `linux/amd64` 和 `linux/arm64`。Buildx 按固定 Digest 复制 GHCR 索引及其内容，不重复构建，并比对完整的平台和 BuildKit Attestation 描述符集合。现有 11 个 Release 附件保持不变；镜像引用文件继续记录 GHCR，发行说明增加 Docker Hub 版本地址。

发布前创建 Docker Hub 仓库，将 `DOCKERHUB_USERNAME` 配置为仓库 Actions Variable（也支持 Secret），将具有读写权限的 `DOCKERHUB_TOKEN` 配置为 Actions Secret。创建 Tag 前检查凭据是否存在；登录及推送权限在发布阶段验证。不要把令牌写入源码或日志。

Docker Hub 版本镜像同步成功后才创建 GitHub Release。已有版本标签的平台内容或 Attestation 描述符不一致时拒绝覆盖。建议在 Docker Hub 可用时配置版本标签不可变，并排除 `latest`，以防止其他客户端覆盖；GitHub Release immutability 不保护 Docker Hub 标签。

Release 附件及 Attestation 验证完成后，只有被 GitHub 标记为最新稳定版的发行才更新 `docker.io/<DOCKERHUB_USERNAME>/lingshu-gate:latest`。预发布版和旧版本重跑不会移动 `latest`。发布 Job 串行执行。若更新 `latest` 失败，已发布的版本和 Release 保留，工作流失败。重跑检测到已有不可变 Release 时只验证它，并跳过 `latest` 提升；恢复失败的 `latest` 更新须使用已验证版本 digest，单独审核镜像同步操作。GHCR、Docker Hub 和 GitHub Release 之间不是原子事务，失败时可能已有一个仓库的版本镜像发布成功。不要为重试而删除或替换已发布版本标签。

Docker Hub 镜像包含 BuildKit SBOM/Provenance Manifest。GitHub 附件 Attestation 仍属于 GitHub Release 附件；可选 Cosign 签名仍针对 GHCR Digest，不额外创建 Docker Hub 签名。

## 0.4.0 功能与边界

本版将内置 OAuth 与 Git/网络控制面整合，保留既有 API token 和外部 IdP 验证。README 按网关、RBAC、工具治理、凭据、项目交付、个人工作区、审计/保留及发行能力提供完整导航；中英文截图来自相同候选代码的合成实例。

内置 OAuth 默认关闭，复用 Gate 用户与 RBAC，提供机密静态客户端、S256 PKCE、每用户工具同意、单次授权码、刷新轮换、加密 RS256 私钥和实时撤销检查。独立公网资源不要求公开 Console。保留 `0006_builtin_oauth`、`0007_auth_session_purpose` 和 `0008_oauth_interaction_capacity` 的独立注册。外部 IdP 模式仍只负责资源验证，不托管 provider 的授权流程；两种模式均不创建隧道。详见[内置 OAuth](builtin-oauth.md)和[外部资源访问](external-connections.md)。

系统设置新增网络与依赖页：命名代理的加密/脱敏版本、独立 Git/安装默认项、inherit/direct/profile 项目覆盖、独立依赖源、乐观锁、引用保护、审计和独立权限。Git 计划接入现有上传/预检/BuildPlan/构建/部署/启动链路，固定 commit 并限制源码快照。Node 计划识别 npm/pnpm/Yarn Classic 的明确版本与锁文件；未知或冲突返回可操作错误，不静默回退。`0004_gate_git_network` 与 OAuth 迁移同时保留。

**生产安全网络执行器尚未实现，真实 Git 拉取、代理测试、工具准备和指定网络安装继续阻断。** 不放宽 Docker Core、不挂引擎 socket、不回退宿主全局设置。只读 Manifest 校验不执行版本探测；已授权原生启动仅使用管理员复核注册的准确工具。合成测试不认证实际工具下载/安装或运行时隔离。详见[设计与支持矩阵](git-import-network.md)、[整合记录](git-network-integration.md)和[执行器缺口](git-executor-decision.md)。

审核修复还包括嵌套源码根目录一致性、Git 计划成功审计、过期未使用计划的有界清理和配额、保留已使用计划来源，以及 JSON-RPC 保留范围负整数错误码与 OAuth 秘密脱敏的兼容。浏览器修复保持外部接入引导可达、历史构建先加载项目再部署，以及角色搜索框可编辑；不会跳过确认、扩大权限或盲重放写操作。

[验证记录](release-validation.md)区分静态检查、已执行自动化、合成浏览器、真实网络未验证及发行工作流结果。PR 的原生矩阵/Compose 校验不代表已发布；Tag、离线镜像、SBOM、校验和与 GitHub Release 必须在既有工作流实际完成后分别确认。没有生产部署、用户 Git/代理/SSH、外部账号或真实凭据联调。

## 网络与更新能力

- [Cloudflare Tunnel](cloudflare-tunnel.md)
- [版本更新检查](release-updates.md)
