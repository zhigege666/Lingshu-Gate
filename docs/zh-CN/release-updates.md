# 检查与安装更新

打开 **系统设置 → 版本更新**，Gate 会查询 `zhigege666/Lingshu-Gate` 的最新正式版，显示运行版本、最新标签、发布日期、发行说明和链接。点击 **检查更新** 可重新查询。

## 为版本检查指定代理

在 **系统设置 → 网络与依赖** 建立 HTTP 或 HTTPS 代理配置，再到 **版本更新** 选择已启用的配置，点击 **保存并检查**。本次检查即使用所选配置的固定修订。选回 **直连 GitHub** 并保存即可恢复直连。代理凭据使用 Gate 的加密凭据库。Git 拉取、包仓库和 MCP 各自沿用已有网络设置。

具有 `system_settings.manage` 权限的 Agent 可用 `GET /v1/system-settings/updates` 读取当前修订，再向同一路径 `PUT` 提交 `expected_revision`、`proxy_profile_id` 和 `proxy_profile_version`。直连时将两个代理字段置为 null。用 `POST /v1/system-settings/updates/check` 发起检查。

## 开启原生包启动时自动更新

先一起备份数据库、配置和凭据密钥。将 GitHub CLI 安装到运行服务账号的 PATH 中，已验证版本为 `gh 2.103.3`。启动器匿名下载 GitHub 公开制品，再通过 `gh attestation verify` 核验签名工作流、源码提交和时间戳。宿主请求使用宿主代理环境，控制台所选代理用于 Gate 发起的版本检查。

停止原有 Gate 进程，将服务启动命令改为以下命令。在原安装目录运行，或使用可执行文件的绝对路径。

```sh
./lingshu-gate native-update update-start
```

Windows 使用 `.\lingshu-gate.exe native-update update-start`。每次启动会检查正式版，校验对应平台制品的大小、SHA-256 和 GitHub Actions 构建来源，再启动选定的程序。后续也使用这个启动入口，继续沿用原安装的数据、配置及工作区路径。

| `native-update` 后的命令 | 用途 |
|---|---|
| `update` | 检查并准备新版本，下次通过更新启动器启动时生效。可放进宿主机的定时任务。 |
| `start` | 直接启动已选的本地版本。GitHub 暂时不可达时也可使用。 |
| `rollback` | 选回上一版程序。先停服务，如果数据库已迁移，启动旧版前还须恢复与其匹配的备份。 |

从 0.5.10 接入时，先校验 0.5.11 发行包并解压到单独目录。停掉旧进程，用新版可执行文件运行 `native-update update-start --install-dir "/原安装目录"`，在服务配置中保留这个新版启动器路径。启动后检查 `/readyz` 和控制台显示的运行版本。

## Docker 和 Unraid 在线升级与自动升级

在「系统设置 → 版本更新」查看正式版。接入宿主更新器后，管理员可以确认「在线升级」，也可以单独开启「自动升级」。普通检查不会安装。自动升级默认关闭，开启后约每 24 小时检查一次，关闭控制台后仍生效。停机期间错过的检查在下次启动后执行。关闭开关会阻止以后的请求，已交给宿主的请求无法撤回。

![已配置更新器的版本更新页，在线升级按钮可用，自动升级开关关闭](../images/console/zh-CN/v0.5.18-updates.png)

*图中用模拟的 `0.5.18-rc.1` 演示发现正式版后的操作。只想立即升级一次，点击「在线升级」并确认即可。要持续跟随正式版，再单独开启「自动升级」。*

### 宿主一次性配置

1. 一致备份数据库、数据目录、密钥、配置和宿主定义，记录可回退的旧镜像摘要。固定摘要、固定版本、离线包或本地镜像可继续手动升级。选择跟随正式版时，从官方发行说明的 `Docker Hub mirror` 行读取发布者名称，替换下文的 `exampleteam`，镜像名使用短格式 `exampleteam/lingshu-gate:latest`。该标签可变，检查与实际拉取之间可能出现版本变化。
2. 为每个 Gate 单独配置一个 [Watchtower 1.26.0](https://github.com/nicholas-fedor/watchtower/releases/tag/v1.26.0)。仅让受信任的更新器访问 Docker 套接字，这相当于授予宿主级权限。用容器全名限定目标。更新器与 Core 单独共用一个自定义私有网络，更新器别名为 `gate-updater`，不发布 HTTP 端口。请勿关联其他容器或让其他容器复用 Core 的网络命名空间。
3. 在版本库外生成私有随机令牌文件，宿主所有者设置成 UID 10001，权限为 0400。在两个容器中都以只读方式挂载为 `/run/secrets/lingshu_gate_update_token`。只启用 [update 接口](https://github.com/nicholas-fedor/watchtower/blob/v1.26.0/docs/content/http-api/endpoints/update/index.md)。保留 Watchtower 自身的定时轮询关闭，由 Gate 控制台管理时间。

将以下片段合并到现有联网 Compose 配置中，保留 Core 原有安全参数、持久化挂载、端口和网络。如果基础配置要求 `LINGSHU_GATE_IMAGE`，也将其设置成同一个镜像。示例中的容器名称、变量和更新器命令须同时使用实际 Core 名称。

```yaml
services:
  core:
    container_name: lingshu-gate
    image: exampleteam/lingshu-gate:latest
    environment:
      LINGSHU_GATE_UPDATE_CONTAINER: lingshu-gate
    volumes:
      - ./secrets/update-token:/run/secrets/lingshu_gate_update_token:ro
    networks:
      - edge
      - update
  gate-updater:
    image: nickfedor/watchtower:1.26.0
    restart: unless-stopped
    command: ["--http-api-endpoints", "update", "lingshu-gate"]
    environment:
      WATCHTOWER_HTTP_API_TOKEN: /run/secrets/lingshu_gate_update_token
    volumes:
      - ./secrets/update-token:/run/secrets/lingshu_gate_update_token:ro
      - /var/run/docker.sock:/var/run/docker.sock
    networks:
      - update
networks:
  update: {}
```

使用 **Unraid** 时，在持久化的 Gate 模板中设置 Repository、容器名变量和令牌映射。把 Watchtower 加入相同的自定义私有网络，容器名或别名设为 `gate-updater`。按示例配置令牌、套接字映射、环境变量和启动参数，将命令中的目标替换为实际 Gate 容器名。保留原有数据与配置路径、端口映射和隔离设置。不要让其他定时更新器同时管理该容器。镜像拉取使用宿主 Docker 守护进程的网络配置。

### 核对结果

Gate 复查不可变正式版，再通知 Watchtower 按指定容器和镜像异步更新。控制台在一分钟内轮询 `/readyz`，仅当 HTTP 200 且运行版本等于目标版本时提示就绪。若请求中断或仍为旧版，先核对运行版本、更新器日志和 Docker Hub 标签。接单或传输结果不明后，当前进程会在十分钟内阻止重复提交。容器重启会短暂停机，数据库不会自动回退。需要回退时先停止 Core，恢复旧镜像或模板及配套备份。

`GET /v1/system-settings/updates` 返回 `container_update` 和下一次检查时间，单位为 Unix 秒。`POST /v1/system-settings/updates/apply` 和 `PUT /v1/system-settings/updates/automatic` 都要求具备 `system_settings.manage` 权限的同源管理员登录会话，提交当前 `expected_revision` 和 `confirmed: true`。手动升级还需传不带 v 的 `expected_version`，自动开关还需传布尔值 `enabled`。HTTP 202 表示更新器已接单。
