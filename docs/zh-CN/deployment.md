# 部署

[English](../deployment.md) · [文档索引](README.md)

如果需要隔离控制平面和外部 Streamable HTTP 网关，选择 Docker Core。如果 Gate 需要启动可信本机 stdio 进程或执行可信项目构建，选择原生包。

## 部署矩阵

| 方式 | 建议用途 | 本机执行 | 持久化 |
|---|---|---|---|
| Docker Compose Core | 反向代理后的单机网关 | 不支持受管 stdio 或项目构建 | 命名 `config` 与 `data` Volume；只读 Workspace Bind |
| 原生发行包 | 可信工作站或专用服务主机 | 受管 stdio、显式本机受管容器和项目构建 | 明确的平台目录 |
| 源码仓库 | 开发和验证 | 与原生方式相同 | 开发者指定目录 |

所有方式都使用 SQLite，每个数据库只运行一个 Gate 进程。

## 已发布 Docker 本机试用

不克隆源码的本机试用，使用已校验的 Compose 归档，按[开始使用](getting-started.md)明确选择 `compose.quickstart.yaml` / `.env.quickstart.example`。试用使用本机 HTTP、认证、独立数据卷和发行镜像，空工作区只读。包内默认 `compose.yaml` 仍用于 HTTPS 生产配置。

## 源码 Docker Compose

在源码仓库中：

```bash
mkdir -p runtime/workspace
docker compose up -d --build --wait --wait-timeout 120 core
docker compose ps
curl --fail http://127.0.0.1:8000/readyz
```

服务默认只在宿主回环地址发布 `8000`。它以 UID/GID `10001` 运行，根文件系统只读，丢弃全部 Linux Capability，禁止权限提升，以只读方式挂载 Workspace，并限制临时存储和资源。

从私有 Data Volume 读取一次性管理员凭据，登录后立即修改密码：

```bash
docker compose exec core sh -c 'cat /data/initial-admin-credentials.json'
```

密码修改后，该文件会被删除。

### Compose 发行包

发行资产 `lingshu-gate-v<version>-docker-compose.tar.gz` 包含包型专用中英文 README、两个 quickstart 文件和配对的 `DEPLOYMENT.md` / `DEPLOYMENT.zh-CN.md`。生产部署在校验并解压后：

```bash
cp .env.example .env
```

复核每个值，选择固定 Digest 的镜像，准备 Workspace 和 Bootstrap Password 文件，通过 `docker compose config --quiet` 校验，再启动服务。包内部署指南是该发行版准确文件的权威说明。

## 生产 Compose

`compose.prod.yaml` 要求显式提供镜像、初始管理员和密码文件。Linux 上的最小准备流程为：

```bash
export LINGSHU_GATE_IMAGE='ghcr.io/zhigege666/lingshu-gate@sha256:<digest>'
export LINGSHU_GATE_BOOTSTRAP_ADMIN_USERNAME='bootstrap-admin'
export LINGSHU_GATE_WORKSPACE_ROOT='/srv/lingshu-gate/workspace'
export LINGSHU_GATE_TRUSTED_PROXY_IPS='127.0.0.1'
export LINGSHU_GATE_BOOTSTRAP_PASSWORD_FILE="$PWD/secrets/bootstrap-admin-password"

sudo install -d -o 10001 -g 10001 -m 0750 "$LINGSHU_GATE_WORKSPACE_ROOT"
install -d -m 0700 ./secrets
python -c 'import secrets; print(secrets.token_urlsafe(32))' > "$LINGSHU_GATE_BOOTSTRAP_PASSWORD_FILE"
sudo chown 10001:10001 "$LINGSHU_GATE_BOOTSTRAP_PASSWORD_FILE"
sudo chmod 0400 "$LINGSHU_GATE_BOOTSTRAP_PASSWORD_FILE"

docker compose -f compose.prod.yaml config --quiet
docker compose -f compose.prod.yaml run --rm --no-deps --entrypoint sh core -c 'test -r /run/secrets/lingshu_gate_bootstrap_admin_password'
docker compose -f compose.prod.yaml up -d --no-build --wait --wait-timeout 120 core
curl --fail http://127.0.0.1:8000/readyz
```

以上所有权步骤适用于 Linux rootful Docker，仅允许 UID `10001` 读取文件。Rootless 容器引擎和桌面虚拟化使用不同 UID 映射，需要采用等效的受保护映射，并在实际服务账户下检查可读性。校验或读取失败时，修复后再启动。登录必须经过配置好的 HTTPS 入口；loopback 就绪探针成功不代表 Secure cookie 能用于 HTTP 登录。

首次登录后修改管理员密码，并轮换 Provisioning Secret。只要 Compose 定义还引用该文件，就必须持续保护它。

### 反向代理要求

- 终止 TLS，并把明文 HTTP 重定向到 HTTPS。
- Gate 只发布在代理可访问的私有地址。
- 在服务环境中设置 `LINGSHU_GATE_AUTH_COOKIE_SECURE=true`。
- 把 `LINGSHU_GATE_TRUSTED_PROXY_IPS` 设为精确代理地址或最小内部 CIDR；禁止在不受控网络设为 `*`。
- 用代理生成的转发头覆盖客户端提供的值。
- 保持 `/mcp` 和事件流 Endpoint 的流式行为。
- 设置上传大小、Header 大小、空闲超时和速率限制，同时不截断合法的受限操作。
- 如果不应公开 API 发现，则限制 `/docs`。

## 离线 Docker 镜像

Tag 发行提供：

```text
lingshu-gate-v<version>-docker-core-linux-amd64.tar.gz
lingshu-gate-v<version>-docker-core-linux-arm64.tar.gz
```

完成 checksum 和 attestation 校验后，加载匹配的归档：

```bash
gunzip -c lingshu-gate-v<version>-docker-core-linux-amd64.tar.gz | docker load
```

加载后的镜像 Tag 为：

```text
ghcr.io/zhigege666/lingshu-gate:<version>-amd64-offline
```

ARM64 主机在两处名称中都使用 `arm64`。把 Compose Image 变量设为准确的本机 Tag。保留压缩资产和 `SHA256SUMS` 作为部署证据。

## 原生包

校验并解压对应主机架构的归档，再运行 `start.sh` 或 `start.cmd`。启动器使用解压目录内的路径，适合单用户安装。

作为系统服务运行时：

1. 把包放在 Root 拥有的应用目录；
2. 创建不可登录的 `lingshu-gate` 服务账户；
3. 创建独立可写的 Data、Config 和 Workspace 目录；
4. 设置绝对路径的 `LINGSHU_GATE_DATA_DIR`、`LINGSHU_GATE_CONFIG_DIR` 和 `LINGSHU_GATE_ALLOWED_ROOT`；
5. 绑定回环地址或面向代理的私有地址；
6. 让服务管理器在服务账户下直接运行可执行文件；
7. 只对必需目录授予写权限；
8. 配置重启限制，并使用 `/healthz`、`/startupz` 和 `/readyz` 监控。

不要仅为了让下游命令工作，就以管理员或 Root 运行 Gate。应修复所有权，或使用权限更窄的专用执行账户。

## 自定义宿主目录

仓库提供的 Compose 使用命名卷保存 `/data` 与 `/config`。改用宿主 bind mount（包括 Unraid 模板）时，最终宿主路径由部署者负责准备。Bind mount 会遮盖镜像中已经准备的目录树；镜像构建时的属主以及 `/config/mcp.d`、`/data/home`、`/data/cache` 不会自动初始化替换后的宿主路径。

编辑模板或修改实例目录后，核对实际挂载的源路径和目标路径。容器名称、模板默认路径都不能证明当前选中的宿主路径已经准备好。

| 容器路径 | 默认 Core 用户需要的宿主准备 |
|---|---|
| `/data` | UID/GID `10001:10001` 能进入并写入数据目录，能够访问既有数据库及其父目录。 |
| `/data/home`、`/data/cache` | 挂载 `/data` 时准备可写的 home 和 cache 子目录。 |
| `/config/mcp.d` | 在实际 `/config` 宿主源目录下准备该目录，服务需要读、写、进入权限。 |
| `/workspace` | 保持只读挂载，仅为预期工作区提供读取和进入权限。 |

Linux rootful Docker 的**全新空实例**先选定最终宿主根目录。以下示例在根目录已经存在时停止：

```bash
gate_root=/srv/lingshu-gate-instance
(
  set -eu
  if sudo test -e "$gate_root" || sudo test -L "$gate_root"; then
    printf '%s\n' 'Inspect the existing installation before changing ownership or modes.' >&2
    exit 1
  fi
  sudo install -d -o 10001 -g 10001 -m 0750 \
    "$gate_root" "$gate_root/data" "$gate_root/data/home" "$gate_root/data/cache" \
    "$gate_root/config" "$gate_root/config/mcp.d" "$gate_root/workspace"
)
```

既有数据应先检查选定路径、当前属主、权限模式和 ACL，再进行有针对性的修正。保留原有文件模式及凭据文件保护，不无条件递归执行 `chmod` 或 `chown`。Rootless Docker 与 Docker Desktop 应使用实际 UID 映射。可选的 SSH 目录挂载需要单独核对；挂载该目录不会让 Core 获得本机进程执行能力。

使用最终服务相同的镜像、身份和挂载检查目录。以下命令只检查目录元数据和访问条件，不启动 Gate、不读取秘密、不创建探测文件：

```bash
gate_image='ghcr.io/zhigege666/lingshu-gate@sha256:<digest>'
docker run --rm --network none --read-only --user 10001:10001 \
  --cap-drop ALL --security-opt no-new-privileges:true \
  --mount "type=bind,src=$gate_root/data,dst=/data" \
  --mount "type=bind,src=$gate_root/config,dst=/config" \
  --entrypoint sh "$gate_image" -ec '
    id
    for path in /data /data/home /data/cache /config/mcp.d; do
      stat -c "%n uid=%u gid=%g mode=%a" "$path"
      test -d "$path"
      test -r "$path"
      test -w "$path"
      test -x "$path"
    done
  '
```

将示例镜像 digest 和宿主路径替换为实际部署值，并加入实际使用的额外挂载或数据库父目录。访问条件检查不能证明数据库事务一定成功；`--version` 成功只验证程序的版本输出路径，不会完成存储初始化、配置加载或 HTTP 启动。

完整验收需要按复核后的配置启动 Gate，检查持续运行与健康状态、`/readyz`、启动存储诊断和最近一次配置扫描。预期下游配置应另行核对，允许全新空实例。HTTP 资源检查和登录页实际渲染可补充 Console 证据；登录与下游调用仍需要各自获准的验证。参见[配置目录与扫描状态](operations.md#配置目录与扫描状态)。

## 健康探针

| Endpoint | 含义 | 编排器操作 |
|---|---|---|
| `/healthz` | 进程和 HTTP Stack 可响应 | 仅在重复失败后重启 |
| `/startupz` | 初始化完成 | 成功前不接收流量 |
| `/readyz` | 核心存储和请求路径可服务 | 失败时从路由移除 |

单个下游服务异常不应让整个网关 Not Ready。请通过服务状态和诊断单独监控下游。

## 备份

把 Data 和 Config 作为一致的加密整体备份。Workspace 按被管理项目的策略备份。

启用[节点互联](node-links.md)后，每台 Gate 的数据库和 `data_dir/node-identity.key` 必须成对备份和恢复。POSIX 请保留密钥权限 `0600`，Windows 请使用 ACL 将访问限定为运行 Gate 的账号。隔离恢复时先断开与已配对节点的网络，避免两个运行中的 Gate 持有同一身份。

SQLite 部署应：

1. 干净停止 Gate；
2. 复制完整 Data 和 Config 目录，包括凭据密钥文件；
3. 记录应用版本、镜像摘要或构建元数据、备份时间和文件 Hash；
4. 重启 Gate 并校验 Readiness；
5. 在隔离主机测试恢复，且不打印凭据。

不要把复制在线 SQLite 文件作为唯一备份。不要只备份密文而遗漏密钥，也不要让备份权限弱于线上服务。

## 升级

1. 阅读发行说明，并校验 `SHA256SUMS`、Artifact Attestation、SBOM 和 `BUILD-INFO.json`。
2. 记录当前版本和镜像摘要。
3. 停止 Gate 并完成一致备份。
4. 安装新的原生包，或设置固定 Digest 的新容器镜像。
5. 只启动一个 Gate 实例。
6. 检查 Startup 和 Readiness，登录，检查数据库与配置加载，列出下游状态，并执行一个已授权只读工具。
7. 检查审计写入和错误日志，再结束维护窗口。

禁止新旧二进制同时使用同一个 SQLite 数据库。

## 回滚

对已执行 SQLite 迁移 `0028_skills` 的实例，应恢复旧版程序及其配套的升级前备份。重新开放访问前核对之后的授权变更。[升级到 0.5.17](releases.md#升级到-0517)说明技能数据范围与读取检查步骤。

如果新版没有造成不兼容的持久化数据变化，可以恢复旧可执行文件或镜像 Digest，并重启一个实例。如果数据已经变化，应停止 Gate，保留失败状态用于调查，再恢复与旧版本匹配的升级前 Data 和 Config 备份。

回滚是破坏性运维决定。必须先确认准确的备份路径和版本；不要自动删除未知 Volume 或 Data 目录。

## 内置 OAuth 公网路径

可选的[内置授权服务](builtin-oauth.md#公网代理放行清单)增加专用 `/oauth/consent` 页面和独立 `/oauth/assets/` bundle。按精确路径/方法清单放行，Console 根入口 `/`、`/assets/`、图标、旧 `/console`、`/v1`、OpenAPI 和管理面继续私有。Issuer 为固定 HTTPS 来源，资源以 `/mcp` 结尾，授权浏览器页面/API 使用同一 issuer 来源，不从 Host 推导回调或发现 URL。内部 Console 也使用 TLS 时启用 Secure Console Cookie，只信任明确代理 IP 的 forwarded headers。一起备份 SQLite 和受保护的 `data_dir/oauth-signing.key`。边缘日志移除 OAuth 查询/请求体值，并限制大小/频率。静态编译未验证部署兼容性或真实 TLS/浏览器/OAuth 验收。

结构升级保留已发布版本的 Console 会话，并标为明确的 Console 用途；公网同意会话有独立持久化用途。匿名授权票据不占已登录交互池，指南列明全局/用户/客户端上限和独立完成预算。公开与已登录准入分开，但分布式登录/协议滥用仍需代理连接/频率/请求体限制和可信 IP 处理。保持单 Core 进程；这些控制与每授权调用计数不构成分布式可用性保证。

旧二进制忽略新增会话用途列。启用过 OAuth 的安装不能带着仍保留公网同意会话的数据库回滚旧版。须恢复匹配的升级前备份，或独立审查迁移方案，移除这些会话后再运行旧二进制；仅能读取结构不足以保留这条授权边界。

会话用途迁移仅支持已发布、只有 Console 会话的来源版本。不支持从早期未发布 OAuth 候选直接原地升级：启动新版前须离线使全部旧会话失效，或使用新数据库/匹配的已发布版本数据库。不得把旧候选同意会话保留为 Console；迁移无法推断其来源。

Token/revoke 读取请求体之前先按来源限制入站；只读客户端校验通过后，才消耗已认证操作预算（交换/刷新/撤销全局每分钟 180/300/120，每客户端 30/60/30）。未认证失败不能消耗这些预算。入站/失败来源跟踪有界并会淘汰，因此换 IP、共享代理、连接/请求体洪泛以及审计/存储负载仍需边缘限制。只信任明确转发 IP 来源，并在边缘分别限制端点和认证失败流量；不能把保留操作预算视为可用性保证。

## 0.5.0 升级与可选服务

迁移 `0022_tool_preferences`、`0023_tool_argument_policy` 增加偏好和规则持久化。升级前停止写入者，一致备份数据库、配置和凭据密钥。旧二进制不执行参数策略；回退要求匹配备份并核对之后发生的变更。

原生和 Compose 包包含配对指南及 `examples/`。[首次调用](first-call.md)使用独立演示进程或共享 Core 回环网络的辅助服务。连接器和 OpenAPI 适配器也单独运行。Core 保持无特权、根目录只读、不接触引擎 socket。[标准观测](telemetry.md)默认关闭。
