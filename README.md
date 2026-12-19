# TeamWork

团队级 AI 编码及应用发布管理平台。项目包含：

- 前端控制台：React + TypeScript + Vite
- 后端 API：Express + TypeScript
- 运行模式：支持 `mock` 演示模式和逐步切换到真实 Harbor / K8s / 监控提供方

## 当前能力

- 开发环境绑定、Docker/Harbor 配置指引
- Harbor 项目与镜像管理
- K8s 应用部署、停止、重启、删除
- 集群、Pod、Service、Ingress 查询
- 仪表盘与运维监控
- 团队权限与成员管理
- 平台配置中心
- 编码代理交付：从受控工作区或 Git 提交构建镜像，部署到项目的固定 UAT 环境，并管理测试授权

## 目录

- 前端：`/Users/newmba/TeamWork/src`
- 后端：`/Users/newmba/TeamWork/server/src`
- 前端环境变量示例：`/Users/newmba/TeamWork/.env.example`
- 后端环境变量示例：`/Users/newmba/TeamWork/server/.env.example`

## 本地开发

1. 安装依赖

```bash
npm install
npm --prefix server install
```

2. 准备环境变量

```bash
cp .env.example .env
cp server/.env.example server/.env
```

3. 启动后端

```bash
npm --prefix server run dev
```

4. 启动前端

```bash
npm run dev
```

前端默认通过 Vite 代理把 `/api` 转发到 `http://localhost:3001`。

## 工作站 Agent（teamwork.agent.v1）

绑定开发环境后，`POST /api/environments/bind-with-token` 会返回：

- `heartbeat.endpoint`
- `heartbeat.environmentId`
- `heartbeat.token`
- `heartbeat.agentCommand`

长期 Agent Token 只在绑定或显式轮换时返回一次，服务端只保存哈希。已有 Token 不在重连指引或诊断接口中回显；可通过 `POST /api/environments/:id/agent-token/rotate` 显式轮换。解绑和轮换后旧 Token 立即失效。

注意区分两层凭据：上面这个每机器运行时凭据由平台在绑定时签发、只属于一台工作站；而智能体作为 API 调用方的**身份凭据**是 AK/SK（AccessKeyId + SecretKey，HMAC 请求签名），见“智能体访问密钥（AK/SK）”一节。

仓库内提供 Agent 客户端：

- `tools/workstation-agent.mjs`

示例：

```bash
node tools/workstation-agent.mjs \
  --endpoint "http://localhost:3001/api/environments/heartbeat" \
  --environment-id "<env-id>" \
  --token "<heartbeat-token>" \
  --transport auto \
  --agent-type codex \
  --interval 60 \
  --allowed-root /Users/me/work/my-app
```

`--agent-type` 支持 `codex`、`zcode`、`claude-code`、`kimi-code`、`generic`。Agent 使用 `teamwork.agent.v1`，支持能力协商、显式环境路由、ACK/进度/结果、断线结果缓存、重复任务去重和租约恢复。推送任务仍需目标环境具备 `image.push` 能力；Docker 只读盘点需要 `docker.inventory` 能力。

Agent 只在 WebSocket 连接上接收并执行任务（`--transport ws`，或默认的 `auto`）；`--transport http` 只发心跳，不领任务。

`image.build` 任务只接受在本机登记过的工作区根目录：`--allowed-root <工作区的 rootReference>`（可重复）或逗号分隔的 `AGENT_ALLOWED_ROOTS`。登记项必须与 `rootReference` 逐字相同，父目录不算；登记之后 Agent 才解析真实路径，并拒绝越界、符号链接和超过 200 MiB 的构建上下文。

Operation 和 MigrationRun 持久化在 SQLite。后端重启后，Agent 可使用原凭据重连；执行结果未知时先对账，不直接重复推送或部署。

## Docker 应用迁移中心

“应用部署 → 迁移中心”支持：

1. 按 Compose 项目或容器名只读盘点，不返回环境变量值。
2. 生成并人工确认迁移计划及阻断风险。
3. 执行镜像/资源下发、所有权标记、阶段恢复和业务验证。
4. 验证通过后进入 `awaiting_cutover`，由管理员人工切换流量；旧 Docker 应用和源数据保持不变。
5. 需要回滚时，管理员按 MigrationRun 和所有权标记清理目标资源。

真实 kind 环境的 HTTP 验证通过受控 `kubectl port-forward` 执行，不需要开放公网入口。真实生产数据迁移不自动执行停写或切换。

## Codex / ZCode / Claude Code / Kimi Code 适配器

CLI 与 MCP 共用同一组受控工具。迁移与镜像推送 8 个：`migration_inventory`、`migration_plan`、`migration_validate`、`image_push_request`、`deployment_apply`、`migration_status`、`migration_retry`、`migration_rollback`。交付与 UAT 环境 13 个：`workspace_register`、`delivery_create`、`delivery_status`、`delivery_cancel`、`delivery_retry`、`delivery_rollback`、`environment_status`、`environment_restart`、`environment_stop`、`environment_start`、`environment_logs`、`environment_access_get`、`environment_access_request`。工具不提供任意 shell、秘密读取或智能体自审批；公网开放仍需管理员在平台上审批。

```bash
# MCP stdio server
TEAMWORK_API_BASE_URL=http://127.0.0.1:3001/api \
TEAMWORK_ACCESS_TOKEN=<api-token> \
TEAMWORK_AGENT_CLIENT=codex \
node tools/mcp-server.mjs

# CLI 示例
node tools/agent-adapter.mjs \
  --client codex \
  --tool delivery_status \
  --input '{"id":"<delivery-run-id>"}'
```

各客户端的 MCP 配置中加入同一个服务器，只是 `TEAMWORK_AGENT_CLIENT` 取自己的名字：

```json
{
  "mcpServers": {
    "teamwork": {
      "command": "node",
      "args": ["/path/to/TeamWork/tools/mcp-server.mjs"],
      "env": {
        "TEAMWORK_API_BASE_URL": "http://127.0.0.1:3001/api",
        "TEAMWORK_ACCESS_TOKEN": "<api-token>",
        "TEAMWORK_AGENT_CLIENT": "codex"
      }
    }
  }
}
```

| 客户端 | `--client` / `TEAMWORK_AGENT_CLIENT` | 验证范围 |
| --- | --- | --- |
| Codex | `codex` | 协议与权限测试通过；实机操作未验证 |
| ZCode | `zcode` | 2026-12-06 实机验证通过：作为构建执行者（`--agent-type zcode` 的工作站 Agent，真实 docker build/push）与经受控接口的发起者（`client=zcode` 的 workspace_register → delivery_create → delivery_status → environment_stop），在真实 Harbor + kind 上 82 秒完成 build→push→deploy→verify 全链路 |
| Claude Code | `claude-code` | 同上 |
| Kimi Code | `kimi-code`（`kimi` 为别名） | 同上 |

`TEAMWORK_ACCESS_TOKEN` 是管理员签发的持久化 API Token（`POST /api/auth/api-tokens`），按最小 scope 授权：`workspace:write`、`delivery:write`、`environment:read`、`environment:operate`、`access:request`，可以限定项目；令牌只在创建时显示一次。权限按用户角色、项目、Token scope 和 Agent 能力判定，不因客户端不同而放宽。**该 Bearer 令牌为过渡方案**；推荐的智能体身份凭据是下面的 AK/SK，两者并行可用。

### 智能体访问密钥（AK/SK）

机器客户端的签名凭据，与人类“用户名+密码”相对：AccessKeyId（`tak_` 前缀）标识身份、可出现在日志里；SecretKey（`tsk_` 前缀）只在创建与轮换时展示一次，服务端 AES-256-GCM 加密存储，请求以 HMAC 签名过线，密钥本身永不上传。

- 签发/管理（管理员）：`POST /api/auth/agent-keys`（创建，返回一次性 `secretKey`）、`GET /api/auth/agent-keys`、`POST /api/auth/agent-keys/:id/rotate-secret`（换 SK 不换 AK，旧 SK 立即失效）、`DELETE /api/auth/agent-keys/:id`（吊销）。页面入口在“平台配置 → 智能体凭据（AK/SK）”。
- 签名规范 v1：请求携带 `X-TAK-Key` / `X-TAK-Timestamp`（epoch 秒）/ `X-TAK-Nonce`（≤64）/ `X-TAK-Signature`；`stringToSign = [METHOD, 原样 path+query, sha256hex(请求体原始字节或空串), timestamp, nonce].join('\n')`，`signature = hex(HMAC-SHA256(SecretKey, stringToSign))`。
- 防重放：时间窗 ±300 秒，nonce 单进程一次性（重启后窗口内的 nonce 记忆清空，属已知边界）。scope 与项目围栏和 `twk_` 令牌共用同一套判定（`requireScope` / 项目限定）。验签失败返回 401 与稳定代码：`unknown_key` / `key_revoked` / `key_expired` / `expired_timestamp` / `replayed_nonce` / `invalid_signature` / `user_disabled`。
- 适配器用法：环境变量 `TEAMWORK_ACCESS_KEY_ID` + `TEAMWORK_SECRET_KEY`（或 CLI `--access-key-id` / `--secret-key`）；`tools/agent-contracts.mjs` 导出 `agentKeySignatureHeaders` 供自研客户端复用。
- SecretKey 加密主密钥：env `AGENT_KEY_MASTER_KEY`（32 字节 base64）；未配置时开发模式自动生成 `.runtime/agent-key-master.key`（0600）；生产必须显式配置。

## 编码代理交付与固定 UAT 环境

编码代理不直接操作 Docker、Git 凭据或 kubectl。它通过受控 API 或 MCP 工具发起“交付”，由平台编排：

1. **登记工作区**：`POST /api/workspaces/register`（工具 `workspace_register`）把一个本机目录登记为受控工作区，绑定项目、构建 Agent 所在的开发机和默认 Dockerfile。平台只保存路径引用，登记时不读取文件。
2. **发起交付**：`POST /api/deliveries`（`delivery_create`）带 `Idempotency-Key`，返回 202 和运行单；同一个键的重复请求得到同一张运行单。
3. **构建**：工作区构建由该开发机上的 Agent 执行 `docker build`，参数只有 `--file`、`--tag` 和可选的 `--target`；上下文上限 200 MiB、超时 15 分钟、日志上限 64 KiB 且脱敏。Git 构建由专用 Runner Agent 从白名单仓库的完整提交 SHA 克隆后构建。
4. **推送**：复用镜像推送预检和现有推送通道，推到项目的 Harbor 项目。
5. **部署与验证**：每个项目只有一个固定的 UAT 环境（`key=uat`），稳定地址为 `uat-<项目 ID 前 8 位>.<ingressDomain>`，位于项目的第一个白名单 namespace。新版本先以候选 Deployment 部署，验证通过后才替换当前版本；验证失败时旧版本继续服务，环境标记为 `degraded`，交付不会显示成功。同一个 UAT 环境一次只部署一个版本：同时发起的交付依次验证，后到的在先到的完成前停在“验证中”。
6. **后续**：`delivery_cancel` / `delivery_retry` / `delivery_rollback`，以及对环境的 `environment_restart` / `environment_stop` / `environment_start` / `environment_logs`。回滚是为一个已验证版本新建一张交付运行单，不改写历史，也不回滚 PVC 数据；工作区事后被撤销也不影响回滚。

“交付中心”页面的“交付记录”和“UAT 环境”页签对应以上接口。

### 两种构建

| | 工作区构建 | Git 构建 |
| --- | --- | --- |
| 请求 | 不带 `source` | `source: { kind: 'git', repository, commitSha, credentialRef? }` |
| 执行者 | 工作区绑定的开发机 Agent（能力 `image.build`） | 专用 Runner Agent（能力 `image.build.git`） |
| 平台开关 | 无 | `GIT_RUNNER_ENVIRONMENT_ID`、`GIT_REPOSITORY_ALLOWLIST`（逗号分隔） |
| Agent 开关 | `--allowed-root <工作区 rootReference>` 或 `AGENT_ALLOWED_ROOTS` | `--enable-git-builds` 或 `AGENT_ENABLE_GIT_BUILDS`，以及 `AGENT_GIT_CREDENTIAL_DIR` |
| 凭据 | 不需要 | `credentialRef` 是 Runner 本机 `AGENT_GIT_CREDENTIAL_DIR` 下一个文件的名称；凭据不随请求、结果或日志传输 |

- 分支名、可变引用、非 40 位提交 SHA、白名单外的仓库都在落库前被拒绝；子模块不克隆。
- Agent 领不到任务时交付不会永远挂着：每次推进都会再把构建交给 Agent，用完尝试次数后运行单以可重试的失败结束，并写明原因。
- 推送镜像的机器需要自行 `docker login` 到 Harbor：`IMAGE_PUSH_PROVIDER=docker-cli` 时是后端所在主机，`workstation-agent` 时是执行构建的 Agent。平台不向 Agent 下发 Harbor 口令。
- `DELIVERY_PROGRESS_INTERVAL_MS`（默认 2000）是后端推进交付运行单的间隔。

### 访问

- **办公网**：UAT 的 Ingress 带办公网 CIDR 白名单。配置了 `PLATFORM_ACCESS_AUTHORIZE_URL`（集群内可达的平台鉴权地址，例如 `http://host.docker.internal:3001/api/access/authorize`）之后，Ingress 通过 forward-auth 校验平台会话和 AccessGrant：未登录返回 401，没有授权返回 403。环境创建者自动获得初始 tester 授权，其他测试人员由项目管理员在“交付中心 → UAT 环境”里授权；不配置该地址时只有 CIDR 白名单生效。
- **公网**：申请、管理员审批（必须 TLS）、10 分钟一次性分享链接和撤销在 API 与页面中已实现并有测试覆盖；一个公网域名只能由一个环境持有，已被占用时审批返回 409。**审批不会在集群里创建公网 Ingress 或 TLS 证书**，分享链接指向公网域名下的 `/api/access/public-share/exchange`，这条路径目前也没有路由。也就是说公网入口的集群侧尚未实现，真实环境中的公网访问未验证。公网默认关闭。

### 验收

```bash
node tools/delivery-uat-smoke.mjs                       # 真实环境；需要真实 Harbor 与 kind
node tools/delivery-uat-smoke.mjs --with-public-exposure  # 另走一遍公网申请、审批与撤销，需要 E2E_PUBLIC_HOST
node tools/delivery-uat-smoke.mjs --without-ingress       # 集群里没有 Ingress 控制器时用：需要办公网地址的步骤标为 SKIP
node tools/delivery-uat-smoke.mjs --allow-mock --keep     # 只检查脚本自身：mock provider，不算验收
```

脚本绑定一台开发机、启动 Agent、登记示例应用 `tools/fixtures/uat-demo` 的工作区，依次交付两个版本和一个必须验证失败的版本，再回滚、停止、启动，并检查谁能访问办公网地址。它会替换项目 UAT 环境正在服务的版本，结束时回滚到原来的版本；UAT 环境是脚本自己创建的，则把它停掉。交付运行单和审计记录保留。默认不开放公网。报告写到 `.runtime/reports/delivery-uat-smoke-latest.json`。

集群里没有 Ingress 控制器时加 `--without-ingress`：经办公网地址访问的那一步标为 SKIP 并写明原因，其余步骤照常执行，报告里注明“经 Ingress 的访问未检查”。它不能与 `--with-public-exposure` 同时使用。

`E2E_INGRESS_ADDRESS` 支持写成 `host:port`：办公网地址按 `OFFICE_INGRESS_PROTOCOL`（默认 https）访问控制器的 443，宿主机 80/443 端口被占用或被本机代理劫持时，可以把一个空闲高位端口转发到节点 443 再指向它（本机验收 2026-12-16 用的是 `docker run --network kind -p 127.0.0.1:9443:443 alpine/socat tcp-listen:443,fork,reuseaddr tcp:<kind 节点>:443`，冒烟用 `E2E_INGRESS_ADDRESS=127.0.0.1:9443`；控制器的自签证书由冒烟忽略校验）。

**真实验证范围**

| 项目 | 状态 |
| --- | --- |
| 工作区构建 → 推送 → UAT 部署与验证（真实 Harbor + kind） | 2026-12-16 在真实 Harbor + kind + ingress-nginx 上全量通过（21 步全过、0 跳过；2026-12-05 曾以 `--without-ingress` 通过 20 步 + 1 跳） |
| Agent 经 WebSocket 领取并执行真实 `docker build` | 已在真实环境验证（真实 Harbor + kind，真实 Agent 与 Docker） |
| 办公网授权判定：未登录 401、无授权 403、创建者 200 | 2026-12-16 经真实 ingress-nginx forward-auth 验证：匿名 302 至登录页、无授权 403、创建者 200 且 release 正确。同轮修复两个 forward-auth 缺陷：authorize 只接受 POST（nginx 子请求沿用浏览器 GET）、不解析 `X-Original-URL`（nginx 会把发往鉴权服务的 Host 改写成鉴权后端地址） |
| 回滚、停止/启动 | 2026-12-16 经办公网地址验证：回滚后旧版本恢复服务；停止会缩容并摘除 Service 端点选择器（排空中的 pod 仍 Ready，仅缩容不足以让地址下线），地址数秒内下线，启动时恢复选择器并重新验证 |
| 旧版本保活、失败版本不替换当前版本 | 2026-12-16 在真实办公网地址验证：v2 滚动期间连续探测 0 失败；坏版本在 verify 阶段失败、当前版本不变、环境转 `degraded`，期间同样 0 失败 |
| Git 构建 | 未验证：需要 Runner、白名单仓库和凭据 |
| 公网 Exposure | 集群侧入口未实现，未验证 |
| Codex / Claude Code / Kimi Code | 协议测试通过；实机操作未验证 |
| ZCode | 2026-12-06 实机验证通过（真实 Harbor + kind）：工作站 Agent 以 zcode 类型真实执行构建与推送，ZCode 经受控接口（`client=zcode`）发起并跟踪交付、停止环境，82 秒走完 build→push→deploy→verify |

## 可靠性与真实迁移验收

```bash
# 独立 SQLite 下的三 Agent、后端重启、重连和重复回执验收
node tools/reliability-acceptance.mjs

# 真实 Docker → kind 迁移、HTTP 验证和回滚清理
node tools/migration-real-pilot.mjs
```

报告输出到 `.runtime/reports/reliability-acceptance-latest.*` 与 `.runtime/reports/migration-real-pilot-latest.*`。

## 运行模式

后端目前支持三类 provider：

- `HARBOR_PROVIDER=mock|real`
- `K8S_PROVIDER=mock|real`
- `MONITOR_PROVIDER=mock|derived`
- `IMAGE_PUSH_PROVIDER=mock|docker-cli|workstation-agent`

默认推荐：

- `HARBOR_PROVIDER=mock`
- `K8S_PROVIDER=mock`
- `MONITOR_PROVIDER=derived`

这表示：

- Harbor 走内存数据回退
- K8s 走内存数据回退
- 监控数据根据部署和 Pod 状态派生，而不是纯静态 mock

## 接入真实 Harbor

将 `server/.env` 中以下变量配置为真实值：

```bash
HARBOR_PROVIDER=real
IMAGE_PUSH_PROVIDER=docker-cli
HARBOR_API_BASE_URL=https://your-harbor.example.com/api/v2.0
HARBOR_UI_BASE_URL=https://your-harbor.example.com
HARBOR_ENDPOINT=your-harbor.example.com
HARBOR_USERNAME=...
HARBOR_PASSWORD=...
```

真实 Harbor 模式下，以下接口会优先走 Harbor API：

- `/api/harbor/projects`
- `/api/harbor/projects/:id/repositories`
- `/api/images`
- `/api/images/:id`
- `/api/images/:id` 删除

镜像推送当前已支持任务执行模型：

- `IMAGE_PUSH_PROVIDER=mock`：模拟执行 `tag/push`
- `IMAGE_PUSH_PROVIDER=docker-cli`：调用平台后端所在机器的 `docker image inspect/tag/push`
- `IMAGE_PUSH_PROVIDER=workstation-agent`：通过 WebSocket 派发给开发机 agent 执行 `docker image inspect/tag/push`

当前限制：

- `docker-cli` 模式默认在平台后端所在机器执行，不等价于“办公电脑一键推送”
- `workstation-agent` 需要开发机在线并启动 `tools/workstation-agent.mjs`，否则任务会超时失败

## 接入真实 Kubernetes

将 `server/.env` 中以下变量配置为真实值：

```bash
K8S_PROVIDER=real
KUBECONFIG=/absolute/path/to/kubeconfig
K8S_CLUSTER_NAME=your-cluster
K8S_CLUSTER_VERSION=v1.28.4
OFFICE_INGRESS_DOMAIN=ai-platform.office.local
OFFICE_INGRESS_CLASS=office-nginx
OFFICE_NETWORK_CIDRS=10.0.0.0/8,172.16.0.0/12,192.168.0.0/16
```

真实 K8s 模式下，以下接口会优先走集群：

- `/api/k8s/cluster`
- `/api/k8s/diagnostics`
- `/api/k8s/nodes`
- `/api/k8s/namespaces`
- `/api/k8s/namespaces/:namespace/pods`
- `/api/k8s/namespaces/:namespace/services`
- `/api/k8s/namespaces/:namespace/ingresses`
- `/api/deployments`
- `/api/deployments/:id`
- `/api/deployments` 创建
- `/api/deployments/:id/restart`
- `/api/deployments/:id/stop`
- `/api/deployments/:id` 删除

部署创建会在真实模式下尝试创建：

- `Deployment`
- `Service`
- 可选 `Ingress`

Ingress 暴露策略（已强制）：

- 当 `ingressEnabled=true` 且未填写 `ingressHost` 时，后端会自动生成 `<app>-<namespace>.<OFFICE_INGRESS_DOMAIN>`
- 若手动填写 `ingressHost`，必须属于 `OFFICE_INGRESS_DOMAIN`（拒绝公网域名）
- 真实集群创建 Ingress 时会自动写入
  - `ingressClassName: OFFICE_INGRESS_CLASS`
  - `nginx.ingress.kubernetes.io/whitelist-source-range: OFFICE_NETWORK_CIDRS`
  - 以限制仅办公网网段访问

## 监控模式

`MONITOR_PROVIDER` 支持：

- `mock`：沿用内存随机指标
- `derived`：基于 K8s/部署状态派生 CPU、内存、网络和 Pod 列表

当前 `derived` 模式已经接入：

- 仪表盘统计
- 单部署监控详情
- Pod 状态来源

在 `K8S_PROVIDER=real` 时会优先读取 `metrics.k8s.io` 的 Pod CPU/内存样本；若不可用则自动回退派生值。

## 运行时状态检查

登录后可通过以下接口查看当前 provider 实际运行状态：

```bash
GET /api/platform/runtime
```

返回内容包含：

- 平台模式与办公网入口
- Harbor provider 状态
- K8s provider 状态
- Monitor provider 状态
- real provider 是否已完成必要配置
- 缺失环境变量与初始化错误提示

## 验证

本地栈管理：

```bash
npm run stack:start
npm run stack:status
npm run stack:repair
npm run stack:stop
```

默认地址：

- 前端：`http://127.0.0.1:5174`
- 后端：`http://127.0.0.1:3001`
- 存活检查：`http://127.0.0.1:3001/health`
- 就绪检查：`http://127.0.0.1:3001/ready`

运行日志与 PID 状态写入：`.runtime/local-stack/`

- `stack:repair` 会在检测到前端/后端异常时，只重启异常的一侧。

前端构建：

```bash
npm run build
```

后端测试：

```bash
npm --prefix server test -- --runInBand
```

当前基线：

- Jest 测试已固定使用 `mock/derived` provider 组合
- 当前仓库状态下后端 API 用例已验证 `76 passed, 76 total`
- 该结果用于保证本地回归稳定，不等价于真实 Harbor / Kubernetes 网络已验证

Provider 自检：

```bash
npm --prefix server run self-check
```

真实模式一键预检（self-check + k8s smoke）：

```bash
npm --prefix server run preflight-real
```

Kubernetes 联通烟测（默认只读）：

```bash
npm --prefix server run k8s-smoke
```

Kubernetes 联通烟测（含最小写入闭环：创建并删除 smoke deployment）：

```bash
K8S_SMOKE_ENABLE_WRITE=true K8S_SMOKE_NAMESPACE=default npm --prefix server run k8s-smoke
```

持久层（P0：SQLite 文档库）：

```bash
# 将既有 .runtime/*.json 状态导入 SQLite（默认 server/.runtime/teamwork.db）
npm --prefix server run data:migrate
# 清理 e2e 测试数据（用户 / 发布与推送审批记录）
npm --prefix server run data:clean-e2e
```

- 持久层默认使用 SQLite（better-sqlite3，同步接口、零运维），通过 `STORE_BACKEND=sqlite|json` 切换回旧 JSON 文件模式
- 数据库文件位置用 `STORE_DB_FILE` 指定（已在 `server/.env` 配置）；快照格式与旧 JSON 完全一致，首次读取时自动从遗留 JSON 迁移
- 测试环境使用独立库文件（`server/.runtime/test-teamwork.db`，见 `server/jest.setup.js`），不污染正式数据
- e2e 账号（`invite-e2e-*` / `closed-loop-*`）创建时自动打标 `source=e2e`

管理员/普通用户关键流程联调烟测（运行态与网络闭环策略校验 -> 邀请 -> 激活 -> 镜像审批 -> 发布审批 -> 公网域名 Ingress 拒绝校验 -> 办公网 Ingress 校验）：

```bash
npm run workflow-smoke
# 严格模式（Ingress 校验必须 ready）
npm run workflow-smoke:strict
# 本地一键模式（自动检查/启动后端，再执行烟测）
npm run workflow-smoke:local
# 本地一键严格模式
npm run workflow-smoke:local:strict
# 对比最近两次烟测报告
npm run workflow-smoke:compare
# 本地验收门禁（烟测+对比+总报告）
npm run acceptance:local
# 严格 Ingress 门禁
npm run acceptance:local:strict
# 严格门禁 + warning 也判失败
npm run acceptance:local:strict:hard
# 真实环境发布前一键验收（runtime real 检查 + preflight-real + strict gate）
npm run acceptance:real-ready
# Harbor 暂不可达时的临时验收路径
npm run acceptance:real-ready:harbor-bypass
# 最终硬门禁（Harbor 诊断严格通过 + 无 warning）
npm run acceptance:real-ready:hard
# 真实环境配置体检（检查 server/.env）
npm run acceptance:real-env-check
# 真实环境配置引导（自动切换 provider 为 real 并备份）
npm run acceptance:real-env-bootstrap
# Harbor hosts 引导（写入主机与 kind 节点 hosts）
npm run acceptance:harbor-hosts-bootstrap
# 真实环境数据库+应用闭环验证（含 Secret + ConfigMap + Job schema 初始化）
KUBECONFIG=.runtime/kubeconfig-real.yaml npm run workflow:real-closed-loop
# 编码代理交付与固定 UAT 环境验收（会替换并恢复项目 UAT 的当前版本）
node tools/delivery-uat-smoke.mjs
```

可选环境变量：

- `E2E_API_BASE`（默认 `http://127.0.0.1:3001/api`）
- `E2E_ADMIN_EMAIL` / `E2E_ADMIN_PASSWORD`
- `E2E_DEVELOPER_EMAIL` / `E2E_DEVELOPER_PASSWORD`
- `E2E_INVITE_PASSWORD`
- `E2E_STRICT_INGRESS=true`（要求 Ingress 校验必须 ready，`skipped` 也算失败）
- `E2E_REPORT_PATH=.runtime/reports/workflow-smoke.json`（输出 JSON 验收报告）
- `E2E_REPORT_LATEST_PATH=.runtime/reports/workflow-smoke-latest.json`（覆盖写最新 JSON 快照）
- `E2E_REPORT_MARKDOWN_PATH=.runtime/reports/workflow-smoke-latest.md`（输出 Markdown 摘要）
- `E2E_NAMESPACE=default`（`workflow:real-closed-loop` 的目标命名空间）
- `E2E_ENABLE_INGRESS=true|false`（是否为应用模板生成 Ingress）
- `E2E_INGRESS_DOMAIN=ai-platform.office.local`（应用 Ingress 域名后缀）
- `E2E_KEEP_RESOURCES=true`（闭环脚本执行后保留导入资源）

`workflow-smoke:local` 默认会生成：

- 时间戳报告：`.runtime/reports/workflow-smoke-*.json`
- 最新快照：`.runtime/reports/workflow-smoke-latest.json`
- 最新摘要：`.runtime/reports/workflow-smoke-latest.md`

`workflow-smoke:compare` 会输出对比摘要：

- `.runtime/reports/workflow-smoke-compare-latest.md`
- 默认聚焦“步骤状态变化”；可通过 `E2E_COMPARE_INCLUDE_DETAIL=true` 展示 detail 变化

`acceptance:local` 会输出门禁报告：

- `.runtime/reports/acceptance-gate-latest.json`
- `.runtime/reports/acceptance-gate-latest.md`
- 可通过 `ACCEPTANCE_FAIL_ON_WARNING=true` 将 warning 视为失败
- `acceptance:local:strict` 默认要求 `k8s provider=real`，mock 环境会前置失败
- 如需在 mock 环境强制执行严格门禁，可设置 `ACCEPTANCE_ALLOW_MOCK_STRICT=true`

`acceptance:real-ready` 仅用于真实环境，执行顺序：

1. 运行态 provider 必须满足：`harbor=real`、`k8s=real`、`imagePush=real/docker-cli/workstation-agent`
2. 执行 `npm --prefix server run preflight-real`
3. 执行 `npm run acceptance:local:strict`

并输出：

- `.runtime/reports/acceptance-real-ready-latest.json`
- `.runtime/reports/acceptance-real-ready-latest.md`
- 如 Harbor 暂不可达但需继续排查后续链路，可临时设置 `ACCEPTANCE_ALLOW_HARBOR_FAILURE=true`
  该模式会跳过 Harbor 依赖步骤（镜像推送审批、发布审批镜像变更）并继续验证其余严格门禁。
  可直接使用 `npm run acceptance:real-ready:harbor-bypass`。
- 最终上线前建议执行 `npm run acceptance:real-ready:hard`，要求 Harbor 网络可达且门禁无 warning。
- 若 Harbor 域名未解析，可先执行 `npm run acceptance:harbor-hosts-bootstrap`（默认使用 `K8S_MASTER_IP`，也可传 `HARBOR_IP=<ip>`）。

建议先执行 `acceptance:real-env-check`，再执行 `acceptance:real-ready`。

若当前仍是 mock 配置，可先执行 `acceptance:real-env-bootstrap`，再补齐凭据项。

`acceptance:real-env-check` 会输出：

- `.runtime/reports/real-env-check-latest.json`
- `.runtime/reports/real-env-check-latest.md`
- 并额外检查 Harbor DNS 解析与 TCP 连通性（提前暴露 `ENOTFOUND` / 端口不通）

生成“平台入口仅办公网访问”Ingress 清单（Deployment/Service/Ingress）：

```bash
npm --prefix server run render-platform-ingress
# 可选输出路径
npm --prefix server run render-platform-ingress -- /absolute/path/platform-office-ingress.yaml
```

该清单默认会：

- 使用 `OFFICE_INGRESS_CLASS` 作为 `ingressClassName`
- 使用 `OFFICE_NETWORK_CIDRS` 作为 `nginx.ingress.kubernetes.io/whitelist-source-range`
- 生成平台入口域名 `platform.<OFFICE_INGRESS_DOMAIN>`（可用 `PLATFORM_INGRESS_HOST` 覆盖）

也可通过平台 API 直接下载（需登录）：

```bash
curl -H "Authorization: Bearer <token>" \
  http://<platform-api>/api/platform/office-ingress-manifest/download \
  -o platform-office-ingress.yaml
kubectl apply -f platform-office-ingress.yaml
```

管理员也可直接触发平台入口下发（real 模式会调用 K8s API create/patch Namespace/Deployment/Service/Ingress）：

```bash
curl -X POST -H "Authorization: Bearer <admin-token>" -H "Content-Type: application/json" \
  http://<platform-api>/api/platform/office-ingress/deploy \
  -d '{}'
```

返回值会包含资源变更结果（created/updated）和回读校验结果（namespace/deployment/service/ingress 的 ready/pending/failed）。

可单独查询当前平台入口校验状态：

```bash
curl -H "Authorization: Bearer <token>" \
  "http://<platform-api>/api/platform/office-ingress/verify"
```

活动日志支持筛选查询（resource/resourceId/type/from/to/userId）：

```bash
curl -H "Authorization: Bearer <token>" \
  "http://<platform-api>/api/monitor/activities?resource=platform-ingress&type=warning&limit=20"
```

## 安全与生产配置

- 生产环境必须设置至少 32 字节的随机 `JWT_SECRET` 和 HTTPS 的 `PUBLIC_BASE_URL`；Harbor API/UI 也必须使用 HTTPS。
- 上线后旧 JWT 会失效。访问令牌有效期为 15 分钟；降权、删除用户和修改密码会立即使访问/刷新令牌失效。
- 每个团队项目需要配置 `namespaces` 白名单。创建部署和导入 YAML 时必须选择项目，未映射的历史资源仅管理员可见和管理。
- 清单导入拒绝特权容器、宿主资源、未授权 namespace 和非 ClusterIP Service；Ingress 的办公网域名、class 和来源 CIDR 由服务端强制规范化。
- `HARBOR_FAIL_OPEN` 生产环境必须为 `false`。权限同步失败返回 502，并保留待对账操作，不能再将失败视为成功。
- `ENABLE_DEMO_USERS=true` 禁止用于生产环境。工作站 Agent 使用本机已有的 Docker 登录会话，平台不再向 Agent 下发全局 Harbor 密码。
- 真实推送只有在 Harbor artifact/digest 查询成功后才会记为成功；Agent 回执校验任务、环境、commandId 和租约，重连后允许同环境恢复结果。
- `/ready` 使用短 TTL 缓存，避免每次请求都启动 Docker 自检进程。
- 请求方地址默认取连接地址，只有配置了 `TRUST_PROXY`（受信任的代理跳数，如 `1`，或地址段）才采信 `X-Forwarded-For`。API 在反向代理或 Ingress 之后时必须配置，否则限流会把所有访客算作同一个地址；API 直接可达时不要配置，否则调用方可以伪造地址绕过登录等限流。

示例生产配置：

```bash
JWT_SECRET=<至少32字节随机密钥>
PUBLIC_BASE_URL=https://platform.example.com
HARBOR_API_BASE_URL=https://harbor.example.com/api/v2.0
HARBOR_UI_BASE_URL=https://harbor.example.com
HARBOR_FAIL_OPEN=false
ENABLE_DEMO_USERS=false
```

## 已知限制

- 前端包体较大，生产构建会有 chunk size warning
- Harbor 真实推送依赖宿主机 Docker CLI 与登录态，需在联调前完成 `docker login` 与内网连通性校验
- 监控真实模式暂未接 metrics-server 或 Prometheus
- 演示账号仅用于显式 demo/test 环境；生产必须使用正式账号、项目授权和会话撤销机制
- 公网 Exposure 的集群侧入口（公网 Ingress、TLS 证书、分享链接交换路径的路由）尚未实现：审批只改变平台状态，不会真正开放公网访问
- UAT 验证的 HTTP / TCP 探测在后端配置了 `KUBECONFIG` 时经 `kubectl port-forward` 访问 Service（后端在集群外，不能直达 ClusterIP），与迁移验证的做法相同；没有 `KUBECONFIG` 时直接探测目标地址。这条路径已在真实 kind 集群确认（2026-12-05）；真实环境需要后端所在机器有可用的 `kubectl`
- UAT 清单不带就绪探针：环境“就绪”只表示容器已经启动，应用是否可用以随后的验证探测为准。因此启动很慢的应用在稳定版滚动更新期间可能短暂接到流量，启动后立刻退出的应用要到验证时才会被判失败

## 当前验证结论

- 前端生产构建已通过：`npm run build`
- 后端 TypeScript 构建已通过：`npm --prefix server run build`
- 后端 API Jest 已通过：`npm --prefix server test -- --runInBand`
- 真实环境 readiness 仍需以 `acceptance:real-env-check`、`preflight-real`、`acceptance:real-ready*` 报告为准
- 编码代理交付与固定 UAT 环境：服务端 Jest（43 套件 / 390 测试）、前端构建与 Playwright 通过；2026-12-16 在真实 Harbor + kind + ingress-nginx 上通过全量端到端冒烟（21 步全过、0 跳过，含经办公网地址的 forward-auth、滚动保活、回滚、停止/启动）；2026-12-06 ZCode 实机验证通过（构建执行 + 受控接口发起，见“真实验证范围”）。Git 构建、公网 Exposure 和其余厂商客户端（Codex / Claude Code / Kimi Code）仍未验证，范围见“编码代理交付与固定 UAT 环境 → 验收”

## 联调 Checklist

切换到真实 Harbor / Kubernetes 前，建议按下面顺序确认：

1. `server/.env` 已填写真实 `HARBOR_API_BASE_URL`、`HARBOR_USERNAME`、`HARBOR_PASSWORD`、`KUBECONFIG`
2. `HARBOR_PROVIDER=real`、`K8S_PROVIDER=real` 后先执行 `npm --prefix server run self-check`
3. 推荐直接执行 `npm --prefix server run preflight-real`
4. 如需单独定位 Kubernetes 权限/连通性，再执行 `npm --prefix server run k8s-smoke`（需要写入验收时加 `K8S_SMOKE_ENABLE_WRITE=true`）
5. 确认 `/api/platform/runtime` 返回的 provider 状态与预期一致，且 `configured=true`
6. 确认 Harbor 账户至少有项目读取权限，Kubeconfig 至少有目标 namespace 的 Deployment/Service/Ingress 操作权限
7. 先验证只读接口：
   `GET /api/harbor/projects`
   `GET /api/harbor/diagnostics`
   `GET /api/images`
   `GET /api/k8s/cluster`
   `GET /api/k8s/diagnostics`
   `GET /api/k8s/namespaces`
8. 再验证写接口（部署创建必须携带 `projectId`，且 namespace 在项目白名单内）：
   `POST /api/deployments`
   `POST /api/deployments/:id/restart`
   `POST /api/deployments/:id/stop`
   `DELETE /api/deployments/:id`
9. 最后在前端确认：
   镜像列表
   部署列表
   监控页 Pod 状态
   平台配置中心 runtime 状态
