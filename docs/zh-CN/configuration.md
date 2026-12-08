# 配置

[English](../configuration.md) · [文档索引](README.md)

Lingshu Gate 从 `LINGSHU_GATE_*` 环境变量读取运行配置。原生包启动器提供包内目录；Docker Compose 提供容器路径和安全网络默认值。

## 常用设置

| 变量 | 原生默认值 | Docker 值 | 说明 |
|---|---|---|---|
| `LINGSHU_GATE_HOST` | `127.0.0.1` | 容器内 `0.0.0.0` | Docker 默认只在宿主回环地址发布端口 |
| `LINGSHU_GATE_PORT` | `8000` | `8000` | Console、API、探针和 `/mcp` 的 HTTP 端口 |
| `LINGSHU_GATE_DATA_DIR` | 平台应用数据目录 | `/data` | 数据库、加密凭据、上传、构建和操作状态 |
| `LINGSHU_GATE_CONFIG_DIR` | 平台应用配置目录 | `/config/mcp.d` | 下游 YAML 和 JSON Manifest |
| `LINGSHU_GATE_ALLOWED_ROOT` | 启动器的 `workspace` 目录 | `/workspace` | 可信本机文件和项目路径的边界 |
| `LINGSHU_GATE_DB_URL` | Data 目录下的 SQLite 数据库 | `sqlite:////data/gate.db` | 每个 SQLite 文件只运行一个 Gate 进程 |
| `LINGSHU_GATE_AUTH_ENABLED` | `true` | `true` | 只允许在隔离的本机调试环境关闭 |
| `LINGSHU_GATE_AUTH_COOKIE_SECURE` | `false` | 本机 Compose 为 `false` | 公共 Origin 使用 HTTPS 时设为 `true` |
| `LINGSHU_GATE_TRUSTED_PROXY_IPS` | `127.0.0.1` | `127.0.0.1` | 允许提供转发头的精确代理地址/CIDR；不得在不受控网络使用 `*` |
| `LINGSHU_GATE_MCP_ALLOWED_ORIGINS` | 配置端口上的回环 Origin | 相同 | `/mcp` 的逗号分隔浏览器 Origin 白名单；非浏览器客户端通常不发送 `Origin` |
| `LINGSHU_GATE_LOG_LEVEL` | `INFO` | `INFO` | 标准 Python 日志级别 |
| `LINGSHU_GATE_LOG_PAYLOADS` | `false` | `false` | Payload 可能含敏感数据，应保持关闭 |
| `LINGSHU_GATE_REQUEST_TIMEOUT_SECONDS` | `30` | `30` | 下游请求时间上限 |
| `LINGSHU_GATE_STARTUP_TIMEOUT_SECONDS` | `30` | `30` | 下游启动和发现时间上限 |
| `LINGSHU_GATE_MCP_MAX_MESSAGE_BYTES` | `33554432`（32 MiB） | 同左 | stdio 单条收发消息、HTTP JSON 响应与 SSE 整段响应/单事件的字节上限；允许 1–268435456 字节，重启 Gate 生效，不能用 0 关闭保护 |
| `LINGSHU_GATE_MCP_GATEWAY_ENABLED` | `true` | `true` | 控制 `/mcp` 路由 |
| `LINGSHU_GATE_RUNTIME_TOOLCHAIN_PATHS` | `{}` | 未设置 | 服务端管理员维护的 JSON 注册表，登记复核过的绝对 Node 与 npm/pnpm/Yarn JS CLI 路径，仅用于固定版本本地启动，不由项目提供 |

Gate 当前 MCP 协议版本为 `2026-07-28`。下游 Manifest 可使用自动协商或明确支持的版本，详见下文；没有全局运行时版本开关。

布尔值使用应用已经实现的格式，建议写 `true`/`false`。无效数值或不支持的部署角色会阻止启动，不会被静默忽略。

## 原生目录布局

发行包启动器会在解压目录中创建可写目录：

```text
lingshu-gate/
  config/
    mcp.d/
  data/
  workspace/
  start.sh          # Unix 包
  start.cmd         # Windows 包
```

直接运行 `lingshu-gate` 时会使用平台应用目录，除非显式覆盖。为了让服务行为可预测，建议明确设置绝对路径的 `DATA_DIR`、`CONFIG_DIR` 和 `ALLOWED_ROOT`。

不要把 Data 目录放在 Web Root 或源码仓库中。凭据密钥材料和审计状态都位于其中，因此应只允许 Gate 服务账户访问。

## 初始管理员

认证开启且数据库没有用户时，Gate 会为 `admin` 生成一次性密码，保存在：

```text
<data-dir>/initial-admin-credentials.json
```

该文件只存在于本机；在支持的平台上使用严格权限创建；API 和日志不会返回密码。管理员首次登录后必须修改密码，Gate 随后删除该文件。

无人值守部署可以配置管理员用户名，并通过部署的 bootstrap password 设置从受保护的绝对路径文件注入初始密码。密码文件必须是普通 UTF-8 文件，只含一个非空行；在 POSIX 系统上不得允许 group/world 写入；也不得保存在仓库中。

## 下游 Manifest

管理员可通过共用 REST/MCP [外部配置流程](external-mcp-configuration.md)核对并登记现有外部 HTTP MCP。它保留已有托管凭据引用，更新使用原始文件摘要 CAS，分开保存、当前连接/发现和未来启动策略。此开发候选未安装 Git 执行器或远程进程 runtime。

Manifest 是存放在 `mcp.d` 中的 YAML 或 JSON 对象。文件名不是身份，`id` 才是。ID 必须匹配 `^[A-Za-z0-9_.-]+$`，并保持稳定，因为授权、凭据、运行状态和审计都会引用它。

### Gate 启动策略

Console、REST API 和外部 MCP 工具的新建配置默认 `enabled=true`、
`startup_policy=gate_start_v1`、`auto_start=true`。明确指定的 `auto_start=false`
或 `startup_policy=legacy_restore` 会保留。保存不代表应用草稿或立即连接。
用户仍可明确停用草稿；已有配置和导入 JSON
中明确的 `enabled=false` 会保留，切换运行方式也不会覆盖。停用提示会打开
现有编辑器，不自动启用、保存或更改 HTTP 信任。应用但不启动可以返回
`loaded`、`external` 或 `stopped`；成功要求配置身份匹配，并确认运行实例
没有启动。

`enabled=false` 阻止所有启动和连接。读取已有文件时，`startup_policy` 缺省为
`legacy_restore`，保留历史的“恢复上次保存运行意图”行为；修改名称、地址或其他
普通字段不迁移策略。明确修改“Gate 启动时自动启动”开关才写入
`startup_policy=gate_start_v1`。下次 Gate 进程启动时，`auto_start=true` 启动受管
MCP 进程或连接已有外部服务，`false` 保持停止。此后的手动启停只控制本轮 Gate
运行，不改变下次启动策略。仅保存不应用、不启动、不停止当前实例。Console
会解释旧策略，直到用户明确修改开关。新写入拒绝不受支持的进程重启/探活配置，
不静默关闭；既有文件仍可读取。

同一 Gate 进程内重载 Manifest 保留当前运行意图。新保存的 `gate_start_v1`
服务保持停止，直到用户显式启动或下次 Gate 进程启动；普通重载不初始化启动
开关，也不恢复更早进程保存的运行意图。旧策略的重载行为不变。

配置编辑读取已保存 Manifest，与运行中 Manifest 分开。编辑会话通过
`expected_config_digest` 提交摘要；旧会话更新返回 HTTP 409，保留用户草稿。
既有 API 调用者仍可省略这个可选并发字段。SQLite 仍要求单 Core。

### 内网 HTTP 信任

HTTPS 和规范回环 HTTP 保留原行为。其他 HTTP 地址必须是 `10.0.0.0/8`、
`172.16.0.0/12` 或 `192.168.0.0/16` 中的字面 IPv4，并由管理员维护的记录绑定
精确 MCP 服务 ID、生命周期身份、IP 和实际端口。默认没有
受信内网地址。DNS 名称、非规范 IP、公网、链路本地、metadata 和其他保留地址
不能进入白名单。用户信息、查询串、fragment 和不安全 URL 语法仍被拒绝。
重定向仍禁止，HTTPS 保留正常 TLS 证书验证。

配置 Dialog 展示精确目标，首次许可随管理员保存一起处理，移除独立的
“授权此地址”步骤。预检查仍离线且不写许可。HTTP 仍不加密；实时 admin
角色、`operations.manage`、会话同源保护、配置/trust 版本校验及审计继续
生效，直接修改磁盘 manifest 不能自行授权。新 `gate_http_mcp_*` 工具向
有明确 scope 的管理员 API token，以及明确同意的管理 OAuth 连接提供相同
审核流程。

管理员可撤销当前许可，再明确恢复；普通保存/重连不能恢复已撤销记录。
独立 `/v1/mcp/http-trust/{server_id}` 管理 PUT 保留，要求 `origins`、
`expected_revision`、`confirmed=true`。保存前批准为 pending，只在保存匹配
服务后生效。策略绑定 `server_binding`，删除和同 ID 重建不能继承上一实例
许可。旧记录仅对已有且匹配的已保存配置迁移一次。连接及请求重查当前策略，
撤销或读取失败后拒绝后续使用。见 [HTTP 管理](external-mcp-configuration.md)。

### 外部 Streamable HTTP

```yaml
id: example-http
name: Example HTTP server
enabled: true
launch:
  type: external
transport:
  type: streamable_http
  endpoint: https://service.example/mcp
  protocol_version: "2026-07-28"
  headers:
    Authorization: "Bearer ${credential:discovery-token}"
timeout_seconds: 30
auto_start: false
```

省略 `protocol_version` 或设为 `auto` 时，先尝试当前 `server/discover`。明确指定 `2026-07-28` 时要求该协议，不回退。HTTP 支持明确指定旧版 `2025-03-26`、`2025-06-18`、`2025-11-25`，从 `initialize` 开始；只在下游确实需要时明确选版。

HTTP 自动协商保留已有精确“不支持发现”JSON-RPC 错误识别，并识别一种初始 HTTP 400 响应：类型为 `application/json`、有效 JSON-RPC 2.0 错误封包、ID 为 null 或匹配请求、整数错误码 `-32000`、消息为 `Bad Request: Server not initialized`（忽略大小写和首尾空白）。只有尚无会话的首次自动发现探测可使用该信号，最多尝试一次旧版初始化，从 `2025-11-25` 开始并接受支持的协商版本。各握手阶段共用启动超时；认证、TLS/信任、网络、限流、服务端和畸形响应失败保留原错误。初始协商不执行或重放工具调用。

服务详情仅在握手成功后展示实际协商版本，未知时不显示版本值。配置变更仍需正常保存、应用和连接；展示元数据不授予访问权。

静态 Header 可以包含 `${credential:<id>}` 引用。Gate 只在下游请求中解析它，并在 API 响应和日志中掩码显示。

共享 HTTP 凭据另要求精确服务/origin/生命周期范围。编辑器支持内联创建并保留配置草稿；轮换使用版本检查和幂等键，已有客户端在下一次派发刷新 Header。保存值不等于下游认证已验证，见[共享服务凭据](shared-system-credentials.md)。

外部 HTTP 连接在工具调用中发现 MCP 会话过期时，会自动重新握手并发现工具一次，无需新增 Manifest 开关。共享会话的恢复由服务锁串行处理。只有访问分类已发布为 `read`，且重新发现后的工具定义未变化，Gate 才自动重试中断的调用一次；下游只读提示不能单独授权重放。写调用或未发布分类的调用会在重连后返回结构化错误 `mcp_session_reconnected_not_replayed`，再次调用前应检查原操作结果。工具定义变化返回 `mcp_tool_changed_after_reconnect`，需要按实际变化重新审核分类。

重连失败，或一次只读重试中再次发生会话过期时，共享运行时标记为 `failed`/`unhealthy`，并返回 `mcp_session_reconnect_failed`；检查下游服务后手动重连。用户独立会话始终使用各自的凭据绑定，不替换共享会话或修改共享健康状态。

外部 Streamable HTTP 服务同样支持配置 `restart_policy`（以及 `restart_policy.health_check`）用于自动断线重连和周期性 `tools/list` 探活；`max_attempts: 0` 表示不设最大次数上限、持续按指数退避自动重连。该策略仅维护 Gate 到外部端点的会话连接，不会启动或停止远端进程；私网信任未授权、已撤销或配置操作待对账等不可重试错误也不会触发自动重连。

对于已发布的工具读写分类，Gate 默认采用 `access_only` 保活策略：当下游工具仅发生常规 `description`、`input_schema` 或 `output_schema` 演进且未引发风险升级时，自动保留原 `published` 分类与审核人/时间戳并刷新指纹，不再反复打回 `stale`；一旦工具被移除或重现、权限/敏感字段等安全边界变化，或风险等级从只读/非破坏性升级为读写/破坏性操作，仍立即标记为 `stale` 并阻断调用直至重新审核发布。

### 受管本机 stdio

受管 stdio 只在原生模式可用，并以 Gate 操作系统账户运行：

```yaml
id: example-stdio
name: Example stdio server
enabled: true
launch:
  type: managed_process
  command: python
  args:
    - server.py
  cwd: /absolute/path/inside/the/allowed/root
  env:
    SERVICE_TOKEN: "${credential:runtime-token}"
transport:
  type: stdio
  protocol_version: "2026-07-28"
timeout_seconds: 30
auto_start: false
```

Stdio 不要求 `transport.endpoint`，可省略或设为 `null`；编辑器保留的空字符串或纯空白会在校验、保存时按未填写处理。表单/JSON 切换仍保留明确填写的 HTTP 地址和请求头。非空地址继续执行 URL 校验；切回 Streamable HTTP 时必须提供有效地址，并满足已有的服务端私网信任要求。保存配置不会启动进程。

Stdio 同样接受省略/`auto`、明确指定 `2026-07-28` 及上述三个旧版；另外仅 Stdio 支持明确指定 `2024-11-05`。自动协商要求已识别的不支持发现信号；现代协议错误 `-32022` 不代表旧版协商。

使用经过复核且位于 Allowed Root 内的绝对 `cwd`。避免 Shell Wrapper，直接配置可执行文件和参数列表。在命令、凭据和工具定义完成复核前，应保持 Auto Start 关闭。

### 显式原生受管容器

原生 Gate 安装可以通过本机容器引擎启动经过复核的容器：

```yaml
id: example-container
name: Example container server
enabled: true
launch:
  type: managed_container
  image: registry.example/server@sha256:<digest>
  mounts:
    - source: /absolute/allowed/input
      target: /workspace
      read_only: true
  environment:
    SERVICE_TOKEN: "${credential:container-token}"
  resources:
    memory: 512m
    cpus: "1.0"
    pids_limit: 128
transport:
  type: stdio
  protocol_version: "2026-07-28"
auto_start: false
```

镜像必须使用小写 SHA-256 Digest。`mounts` 是唯一接受的 Bind Schema：每个 Source 都必须是 `LINGSHU_GATE_ALLOWED_ROOT` 内现存的普通文件或目录，每个 Target 都必须是容器内的非根绝对路径，且不能位于受保护的 `/dev`、`/proc`、`/run`、`/sys` 和 `/tmp` 目录树中；同时不能关闭 `read_only`。Gate 会在执行前再次解析和校验 Source。

每次启动都会强制使用 `--network none`、只读根文件系统、删除全部 Capability、禁止权限提升，以及受保护的 `/tmp` 和 `/run` tmpfs。资源限制始终生效；省略时默认使用 `512m`、`1.0` CPU 和 128 PIDs，硬上限为 `4g`、4 CPUs 和 512 PIDs。Manifest Environment 不能覆盖任何 `LINGSHU_GATE_*` 值或 Docker 进程控制。Docker Core 不提供该模式，也绝不能通过向 Core 服务挂载容器引擎 Socket 来启用。

### 按用户隔离的 HTTP 凭据

外部 HTTP Manifest 可以声明不含 Secret 的用户 Slot：

```yaml
user_credentials:
  - id: personal-token
    name: Personal access token
    description: Used only for this user's downstream calls
    required: true
    injection:
      type: http_header
      name: Authorization
      template: "Bearer {value}"
```

用户通过认证凭据 API 或 Console 绑定值。Gate 会单独加密，在该认证用户的独立 HTTP 请求上下文中注入，并且不会写回 Manifest。受保护的 MCP Header 不能被覆盖。共享 stdio 进程不支持按用户隔离的 Secret。

## 凭据

系统凭据通过 Console 或 `/v1/credentials` 管理。API 响应只显示 ID 和掩码状态，不返回明文。在 `launch.env`、`launch.environment` 或 `transport.headers` 中按以下方式引用：

```text
${credential:credential-id}
```

加密存储和对应密钥文件必须一起备份。加密可避免 Secret 意外进入 Manifest 和 API 输出，但不能防御能够读取整个 Data 目录的主机账户。

## 反向代理

远程访问应：

1. 让 Gate 绑定私有或回环接口。
2. 在可信反向代理终止 TLS。
3. 设置 `LINGSHU_GATE_AUTH_COOKIE_SECURE=true`。
4. 把 `LINGSHU_GATE_TRUSTED_PROXY_IPS` 设置为实际代理 IP 或最小内部 CIDR；默认值为 `127.0.0.1`。
5. 让代理覆盖而不是追加客户端传入的 `Forwarded` 和 `X-Forwarded-*` Header。
6. 为上传和流式端点设置合适的请求大小及超时限制。

信任策略的会话 PUT 会比较浏览器 Origin 与服务实际看到的 scheme/Host/端口。
HTTPS 反代到 HTTP 后端时，代理必须保留外部 `Host`（含非默认端口），覆盖
`X-Forwarded-Proto: https`，且代理的实际后端连接 IP 必须包含在
`LINGSHU_GATE_TRUSTED_PROXY_IPS`。默认仅信任 `127.0.0.1`；容器桥接地址或远端
代理通常需要明确配置。只发送 `Forwarded` 或 `X-Forwarded-Host` 不能替代这些
条件，应用不会用任意转发头绕过 Origin 校验。代理改写 Host 为后端地址、来源未
受信或跨站 Origin 会被拒绝；应修正代理配置，不应关闭同源检查。

不要在不受控网络把可信来源设为 `*`，也不要在代理之外同时暴露 Gate 私有端口。

## 外部 OAuth 资源配置

外部 JWT 鉴权默认关闭，且仅用于 `/mcp`。通过受 `external_connections.manage` 保护的 `GET/PUT /v1/auth/external-connection/config` 配置持久化信任；`LINGSHU_GATE_EXTERNAL_CONNECTION_ENABLED=true` 会被拒绝，不能绕过管理 API。必需项包括精确 issuer/JWKS 配对、客户端允许列表及 audience 到规范资源的映射，启用还要求 Gate 鉴权有效。身份绑定和仅本人可管理的委托是独立记录。

关闭状态 JSON 示例、版本前提、JWT claim 要求、API 路径及未支持的 provider/Tunnel 操作见[外部资源访问](external-connections.md)。验证器启用不等于外部连接成功，外部 JWT 也不能登录 Console API。

## 校验

保存 Manifest 前，使用 Console 或 `POST /v1/mcp/configs/validate` 校验。新建/已有配置的两条校验路由只检查 Schema、本地策略和文件元数据，不执行 Manifest command 或任何版本探测。准确工具版本明确保持未验证，直到已授权启动；校验不授予启动权限，也不证明远程 Endpoint 可信或健康。保存后应检查服务状态、发现的工具、分类和授权，再允许调用。

## 交付网络配置

Native 隔离交付以管理员专用 `LINGSHU_GATE_NATIVE_EXECUTOR` JSON 对象配置，默认关闭，要求 Linux/local、独立 owned root/有界 tmpfs、精确预载镜像 digest、受审 Podman/代理 host 和实际 namespace/cgroup 终止证据。Core 不创建引擎适配器。见 [Native 配置与支持边界](native-executor.md)。

新生成的 manager 本地启动配置带 `launch.toolchain: {manager, version}`，command 仅为工具名 `npm`、`pnpm` 或 `yarn`。带 pin 的绝对/相对执行路径和别名均拒绝。服务管理员通过 `LINGSHU_GATE_RUNTIME_TOOLCHAIN_PATHS` 登记 `node` 与所选 manager：Node 为受审查的绝对原生 `node`/`node.exe`；manager 为受审查的绝对官方 JS CLI 入口（`.js`、`.cjs`、`.mjs`），不使用 shell/Corepack launcher。工具链接解析后须在项目根、Data 和 Manifest 目录之外，注册表和安装文件须防止项目或未授权写入。登记是管理员信任决策，文件名/超时不能证明信任。项目 API 不更新注册表；部署配置修改后需重启 Gate。

只读校验仅检查注册和文件元数据：有效注册给出 `version_verified=false` 警告，缺失/不安全注册给明确错误。仅现有两种 local 客户端在原有已授权启动生命周期内进行有界版本探测，并启动同一注册 Node/CLI 组合。项目 PATH 和宿主环境 PATH 均不能改选这些工具，子进程 PATH 仅包含登记工具目录。版本漂移不回退；pnpm 11 校验实际执行所用的登记 Node >=22.13。构建缓存不供应运行时，不下载/安装工具、不继承交付代理；Core 不探测或启动本地代码。

不带 `launch.toolchain` 的旧 Manifest 保留现有 command/env 和授权启动行为；校验从不执行它们，也不保证准确版本。此前带 pin 的绝对 command 须改为工具名加管理员注册，或另行复核直接 Node 入口。注册表默认空，新固定版本启动在配置前 fail closed。合成测试使用受控夹具验证边界；未配置生产注册表、用户代理或真实依赖源。

系统设置 → 网络与依赖管理命名代理的不可变版本及独立 Git/安装默认项。配置要求 `system_settings.manage`；调用额外要求独立 `network.use` 与既有操作、工具和 token 权限。元数据/引用在 SQLite（`0004_gate_git_network`）；仅写代理地址使用私有加密 CredentialStore 命名空间，认证使用既有凭据 ID。默认项和配置更新需提供预期版本，不改变宿主全局 Git/npm 配置或运行时 MCP 代理变量。

控制 API 包含 `/v1/system-settings/network`、其 `/profiles` 集合、配置引用/删除动作、`/v1/network/options` 与固定目标 `/v1/network/test`。HTTPS 来源计划、拉取、状态、取消以及既有摘要绑定构建服务通过 `/v1/projects/git/*` 提供；参见 [设计与支持矩阵](git-import-network.md)。默认公网 Git 为 `github.com:443`，内网主机/私有 CIDR 必须由管理员显式添加。生产组合尚无受审查安全网络适配器，真实操作仍阻断；不提供放宽 Core 或启用这些宿主联网执行路径的环境开关。

## 内置 OAuth 配置

内置 OAuth 默认关闭，通过受权限控制的 `/v1/auth/oauth/*` API 或**连接基础设施 → Gate 内置 OAuth**配置，不提供环境变量快捷启用。保存固定 HTTPS issuer/resource，明确生成加密签名密钥并登记静态客户端，再启用。客户端密钥仅返回一次，签名私钥不离开加密存储。API token 与外部 IdP 验证继续可用。Scopes、限制及独立公网放行路径见[内置 OAuth 指南](builtin-oauth.md)。

## 可选观测与辅助进程

`LINGSHU_GATE_TELEMETRY` 接受严格 JSON；缺省或空值表示指标和 trace 均关闭。仅启用指标可设为 `{"metrics_enabled":true}`。trace 需要明确完整的 OTLP/HTTP 地址，可选受保护的 token 与 CA 文件。两份 Compose 模板均透传变量。见[标准观测](telemetry.md)。

[演示](first-call.md)、[私网连接器](private-connector.md)、[OpenAPI 适配器](openapi-adapter.md)均为独立 CLI 进程，Core 不会隐式启动。其本地配置和受保护明文凭据文件独立于 Core Manifest 与加密凭据库。`examples/` 使用中性地址和占位符。
