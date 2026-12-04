# TeamWork 智能体应用交付与 UAT 环境设计

**日期**：2026-11-29  
**目标形态**：本机单平台实例、多个开发智能体、项目级固定 UAT 环境  
**目标场景**：开发者在 Codex、ZCode、Claude Code 或 Kimi Code 中完成项目后，通过统一接口完成镜像构建、部署、验证、环境管理和 UAT 分享  
**核心原则**：统一交付运行单、固定环境、默认拒绝、受控构建、持久化任务、幂等恢复、验证后发布、访问可撤销

## 1. 已确认决策与成功标准

### 1.1 已确认决策

- 同时支持开发机 Agent 构建和平台 Git 提交构建，两种构建共用交付、部署、验证和审计链路。
- 第一阶段采用项目级固定 UAT 环境，访问地址稳定，版本通过新交付滚动更新。
- 同时支持办公网登录授权访问和指定环境的公网受控访问。
- 普通 UAT 交付在安全预检通过后自动执行；公网开放、生产部署、特权变更和破坏性操作需要管理员审批。
- 新增交付运行单与应用环境模型，不把持续交付混入 MigrationRun。
- Codex、ZCode、Claude Code、Kimi Code 共用 MCP/HTTP 协议、权限和错误模型。
- 每次应用更新都产生新的交付运行单，不允许智能体绕过运行单直接修改镜像或 Ingress。

### 1.2 成功标准

- 开发者可以通过受控接口从工作区或 Git 提交创建镜像，并将指定 digest 部署到固定 UAT。
- UAT 用户获得稳定地址；办公网未授权用户即使知道地址也不能访问。
- 公网入口默认关闭，审批、TLS、凭证、有效期、撤销、限流和审计完整有效。
- 构建、推送、部署、验证各阶段发生断线或服务重启时，能够恢复或明确阻断，不产生重复外部副作用。
- 新版本验证失败不会误报成功；存在健康旧版本时，稳定 UAT 地址继续提供旧版本服务。
- 环境更新、重启、停止、恢复、日志和回滚均可审计，秘密不会通过 API、MCP 或日志泄露。

## 2. 当前基础与主要缺口

### 2.1 可复用能力

- 项目级授权、namespace 白名单、用户会话和持久化 API Token。
- Agent Registry、Operation Orchestrator、租约、确认、回执、断线恢复和结果对账。
- Harbor 推送审批、真实 artifact/digest 核验和权限同步。
- Kubernetes 清单安全策略、部署、Service、办公网 Ingress、Secret、PVC、Job 和健康检查。
- 部署重启、停止、删除、发布审批、回滚、通知和审计。
- SQLite DocumentStore 和统一 MCP/CLI 适配器。

### 2.2 主要缺口

- 工作站 Agent 当前只执行 `image.push` 和 `docker.inventory`，没有受控源码构建能力。
- 当前 `deployment_apply` 仅处理迁移运行单，不支持通用持续交付。
- 当前“开发环境”表示开发机绑定，不表示部署后的应用运行环境。
- 缺少固定应用环境、版本、交付运行单、测试授权和公网 Exposure 模型。
- 办公网 Ingress 目前没有按应用环境校验平台用户和 AccessGrant。
- 缺少 Claude Code 客户端类型、细粒度智能体授权范围和通用环境生命周期工具。

## 3. 范围与非目标

### 3.1 第一阶段范围

- 工作区注册、受控 Agent Docker 构建和 Git 提交构建。
- DeliveryRun、ApplicationEnvironment、EnvironmentVersion、AccessGrant 和 Exposure。
- 固定 UAT 的构建、推送、滚动更新、业务验证、重启、停止、恢复、日志和版本回滚。
- 办公网登录授权、公网审批、TLS、签名访问凭证、限流、撤销和访问审计。
- 交付中心、环境详情、访问管理和相关 MCP/HTTP 工具。
- 多客户端协议测试、故障注入和真实环境端到端验收。

### 3.2 非目标

- 不做每个 PR 一个临时 Preview 环境。
- 不做生产自动发布、自动数据库迁移或数据库随应用回滚。
- 不提供任意 shell、任意 Docker 参数、宿主机特权或集群管理员权限。
- 不替换完整企业 CI/CD 系统；制品签名、SBOM 和高级漏洞扫描后续增加。
- 不扩展为多实例控制平面，继续使用当前单实例和 SQLite DocumentStore。
- 不承诺分布式 exactly-once；采用至少一次执行、幂等处理和结果对账。

## 4. 总体架构

```text
Codex / ZCode / Claude Code / Kimi Code
                    ↓ MCP / HTTP
        统一认证、项目授权、参数 Schema、幂等
                    ↓
       Delivery Service → DeliveryRun
                    ↓
       Operation Orchestrator（持久化）
          ┌─────────┴─────────┐
          ↓                   ↓
   Agent Build Provider   Git Build Provider
          └─────────┬─────────┘
                    ↓
          Harbor + digest 对账
                    ↓
       Environment Service → 固定 UAT
                    ↓
   Deployment / Service / Ingress / PVC / Job
                    ↓
       就绪、HTTP/TCP、业务验证
                    ↓
          Access Service / 访问鉴权
                    ↓
       办公网 AccessGrant / 公网 Exposure
```

### 4.1 Delivery Service

负责创建交付、校验项目和源码、选择构建提供器、推进阶段、保存结果、取消、重试和回滚。Delivery Service 不直接通过 WebSocket 派发任务，所有外部副作用通过 Operation Orchestrator。

### 4.2 Build Provider

两种提供器输出相同的 BuildResult：

- `agent-docker`：在指定开发机注册工作区内执行受控 Docker 构建。
- `git-runner`：从受管 Git 仓库和完整提交 SHA 构建，使用隔离的非特权执行器。

任何构建都不能直接修改应用环境。BuildResult 必须包含源码版本、Dockerfile、构建上下文摘要、镜像引用、构建时间和脱敏日志引用。

### 4.3 Environment Service

负责固定 UAT 的期望状态、当前版本、目标版本、资源所有权、滚动更新、健康状态和生命周期操作。交付状态和环境运行状态分别管理，环境后续降级不会篡改历史交付结果。

### 4.4 Access Service

负责 AccessGrant、Exposure、Ingress 访问鉴权、公网审批、签名凭证交换、撤销和访问审计。UI 权限与实际 Ingress 访问必须使用同一授权数据。

## 5. 持久化模型

在现有 `reliable-operations-state` 中增加交付、工作区、应用环境和版本记录；访问授权与 Exposure 使用独立文档，避免主文档无限增长。大日志仅保存受控存储引用和摘要。

### 5.1 Workspace

```ts
interface Workspace {
  id: string;
  projectId: string;
  environmentId: string;
  name: string;
  rootReference: string;
  defaultDockerfile: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  revokedAt?: string;
}
```

`rootReference` 仅可由对应 Agent 解析，公开响应不返回完整宿主机路径。工作区绑定项目、开发机和所有者，撤销后不能再创建交付。

### 5.2 DeliveryRun

```ts
interface DeliveryRun {
  id: string;
  projectId: string;
  environmentId: string;
  source:
    | { kind: 'workspace'; workspaceId: string; environmentId: string; revision?: string }
    | { kind: 'git'; repository: string; commitSha: string; credentialRef?: string };
  build: { provider: 'agent-docker' | 'git-runner'; dockerfile: string; target?: string };
  application: {
    name: string;
    port: number;
    replicas: number;
    healthPath: string;
    protocol: 'http' | 'tcp';
  };
  status: 'queued' | 'awaiting_approval' | 'building' | 'pushing' | 'deploying' | 'verifying' | 'succeeded' | 'failed' | 'blocked' | 'cancelled';
  currentStage: string;
  image?: { repository: string; tag: string; digest: string };
  resultEnvironmentVersionId?: string;
  rollbackOfDeliveryId?: string;
  idempotencyKey: string;
  requestHash: string;
  error?: { code: string; message: string; retryable: boolean };
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
}
```

同键同请求返回原交付，同键不同请求返回 409。回滚也创建新 DeliveryRun，通过 `rollbackOfDeliveryId` 关联历史版本，不直接修改历史记录。

### 5.3 ApplicationEnvironment

```ts
interface ApplicationEnvironment {
  id: string;
  projectId: string;
  key: 'uat';
  namespace: string;
  name: string;
  status: 'updating' | 'ready' | 'degraded' | 'stopped' | 'blocked';
  currentVersionId?: string;
  desiredVersionId?: string;
  officeHost: string;
  publicExposureId?: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}
```

第一阶段每个项目最多一个 `key=uat` 环境。namespace 必须在项目白名单内，officeHost 在环境首次创建时固定。

### 5.4 EnvironmentVersion

```ts
interface EnvironmentVersion {
  id: string;
  environmentId: string;
  deliveryId: string;
  imageDigest: string;
  sourceRevision: string;
  status: 'candidate' | 'verified' | 'failed' | 'superseded';
  createdAt: string;
  verifiedAt?: string;
}
```

只有完成资源、初始化 Job、存储和业务验证的版本才能成为 `verified` 并切换为环境当前版本。

### 5.5 AccessGrant 与 Exposure

```ts
interface AccessGrant {
  id: string;
  environmentId: string;
  subject: { kind: 'user' | 'team'; id: string };
  role: 'tester';
  expiresAt?: string;
  revokedAt?: string;
}

interface Exposure {
  id: string;
  environmentId: string;
  kind: 'public';
  host: string;
  status: 'requested' | 'approved' | 'active' | 'rejected' | 'revoked' | 'expired';
  tlsRequired: true;
  approvedBy?: string;
  expiresAt: string;
  rateLimitPerMinute: number;
  createdAt: string;
  revokedAt?: string;
}
```

## 6. API 与智能体工具

### 6.1 路由兼容

现有 `/api/environments` 继续表示开发机绑定。新应用环境统一使用 `/api/application-environments`，避免 ID、权限和返回结构冲突。

### 6.2 工作区与交付 API

```http
POST /api/workspaces/register
GET  /api/workspaces/:id
DELETE /api/workspaces/:id

POST /api/deliveries
GET  /api/deliveries
GET  /api/deliveries/:id
POST /api/deliveries/:id/cancel
POST /api/deliveries/:id/retry
POST /api/deliveries/:id/rollback
```

创建交付返回 202、DeliveryRun ID 和当前状态。同步读取返回阶段、镜像 digest、环境版本和访问信息。取消只阻止尚未产生的副作用；已产生的构建、推送或资源变更必须对账。

### 6.3 应用环境 API

```http
GET  /api/application-environments
GET  /api/application-environments/:id
GET  /api/application-environments/:id/versions
GET  /api/application-environments/:id/logs
POST /api/application-environments/:id/restart
POST /api/application-environments/:id/stop
POST /api/application-environments/:id/start
GET  /api/application-environments/:id/access
POST /api/application-environments/:id/access/grants
DELETE /api/application-environments/:id/access/grants/:grantId
POST /api/application-environments/:id/access/public-request
POST /api/application-environments/:id/access/public-revoke
```

环境销毁、数据删除和生产操作不属于普通智能体工具，第一阶段仅提供管理员 UI/受控接口。

### 6.4 MCP/CLI 工具

- `workspace_register`
- `delivery_create`
- `delivery_status`
- `delivery_cancel`
- `delivery_retry`
- `delivery_rollback`
- `environment_status`
- `environment_restart`
- `environment_stop`
- `environment_start`
- `environment_logs`
- `environment_access_get`
- `environment_access_request`

所有工具使用同一 HTTP API、JSON Schema 和结构化错误。`AGENT_CLIENTS` 增加 `claude-code`。工具按用户角色、项目、Token scope 和 Agent capability 过滤，不因为客户端类型不同而放宽权限。

## 7. 交付与恢复流程

### 7.1 正常流程

1. 校验用户、Token scope、项目、环境、工作区或 Git 凭据引用和应用参数。
2. 持久化 DeliveryRun 和幂等记录，再创建构建 Operation。
3. 构建完成后保存源码版本和上下文摘要，推送 Harbor 并以实际 artifact/digest 对账。
4. 创建候选 EnvironmentVersion，更新固定环境期望状态。
5. 通过滚动更新写入受管 Deployment、Service、Ingress、PVC、ConfigMap、Secret 引用和初始化 Job。
6. 验证副本、初始化 Job、PVC、Service Endpoint、HTTP/TCP 和业务探针。
7. 验证通过后标记版本 `verified`、环境 `ready`、交付 `succeeded`，返回稳定 UAT 地址。

### 7.2 失败行为

- 构建或推送失败：固定环境不发生变化。
- Agent 断线：本地进程执行到安全结束点并缓存结果；重连后按 Operation ID 和请求哈希对账。
- 推送结果未知：查询 Harbor digest，已匹配则继续，否则进入恢复或阻断。
- 部署中断：按环境、DeliveryRun 和资源所有权读取实际状态，只补齐当前阶段未完成资源。
- 验证失败：交付失败，候选版本失败；有健康旧版本时恢复旧版本并保持稳定地址。
- 无法确定外部结果：DeliveryRun 进入 `blocked`，不得盲目重试或自动删除资源。

### 7.3 生命周期与回滚

- 停止只将应用副本缩为零，保留环境、版本、PVC 和访问配置。
- 启动恢复最近一个 `verified` 版本；启动后重新执行健康检查。
- 回滚通过新 DeliveryRun 重新部署已验证镜像 digest，不改写历史交付。
- 应用回滚不回滚数据库或 PVC，数据备份和恢复必须独立审批。

## 8. 安全与访问控制

### 8.1 智能体授权

在现有用户 API Token 上增加可选 scope、项目、环境和客户端限制：

- `workspace:write`
- `delivery:write`
- `environment:read`
- `environment:operate`
- `access:request`

撤销、到期、角色变化、项目成员变化或 Agent 解绑后立即失效。原有未声明 scope 的管理员工具保持兼容，新智能体凭据必须显式授予最小 scope。

### 8.2 构建安全

- 构建只能引用已注册工作区或受管 Git 仓库，不接受任意宿主机路径。
- 禁止特权构建、宿主机网络、Docker socket 挂载、工作区外读取和任意 Docker CLI 参数。
- 限制上下文大小、构建时长、日志长度和资源消耗。
- 秘密通过受管 Secret 引用注入，API、MCP、日志和持久化请求不得包含秘密明文。
- Kubernetes 继续执行非特权、非宿主挂载、ClusterIP、namespace 白名单和资源限额策略。

### 8.3 办公网访问

Ingress 通过统一 forward-auth 调用 TeamWork 鉴权接口。鉴权依据有效平台会话、环境 AccessGrant、有效期和撤销状态，未授权请求返回 403，未登录请求返回登录入口。仅拥有办公网网络连通性不等于拥有 UAT 权限。环境创建者获得初始 tester AccessGrant，其他测试人员必须显式授权；项目管理员可以管理授权，但不会因此获得公网访问豁免。

### 8.4 公网访问

- 独立公网域名和 Exposure，不复用办公网 Ingress 规则。
- 必须管理员审批并启用 TLS、有效期、限流和访问审计。Exposure 默认有效 24 小时，最长 7 天；默认每个来源 IP 每分钟最多 60 个请求，管理员可进一步收紧。
- 分享链接使用 10 分钟有效、一次性签名凭证；凭证只用于换取 UAT 范围的 HttpOnly Cookie，不进入应用日志或长期浏览器存储。Cookie 最长有效 4 小时，且不能超过 Exposure 到期时间。
- Cookie 仅允许访问对应环境和对应路径，撤销 Exposure 后立即失效。
- 公网凭证不得赋予平台 API、项目管理、日志或环境操作权限。

## 9. 页面设计

### 9.1 交付中心

- 创建交付：项目、工作区/Git、构建执行器、端口、健康检查和资源规格。
- 列表：源码版本、构建方式、digest、目标环境、阶段、状态和耗时。
- 详情：阶段时间线、脱敏日志、失败原因、取消、重试和回滚。

### 9.2 UAT 环境详情

- 当前版本、目标版本、副本、资源、验证结果、稳定地址和运行状态。
- 更新、重启、停止、恢复、日志、事件和版本回滚。
- 明确区分交付失败、副本异常、业务验证失败和已停止。

### 9.3 访问管理

- 测试用户/团队授权、有效期和撤销。
- 公网申请、审批、TLS、凭证、限流、撤销和访问审计。
- 复制办公网地址、申请公网链接和撤销访问。
- 管理员处理公网和高风险审批。

## 10. 错误、日志与通知

- 错误响应包含稳定 `code`、可读 `message`、HTTP 状态和可重试标记，不返回堆栈或秘密。
- MCP 使用相同错误码；恢复中和等待审批不是成功。
- 日志按阶段记录有限长度、脱敏文本和 Operation 引用，主文档不保存无限增长输出。
- 交付成功、失败、环境降级、公网审批和访问撤销产生项目范围通知和审计记录。

## 11. 验证与验收

### 11.1 自动化测试

- DeliveryRun 状态机、幂等、取消、重试、回滚和权限测试。
- 两种 Build Provider 的统一 BuildResult、输入边界和秘密脱敏测试。
- Harbor digest 对账、Kubernetes 资源所有权、滚动更新和验证失败恢复测试。
- AccessGrant、forward-auth、Exposure 审批、签名凭证交换、撤销和限流测试。
- 所有客户端共享 MCP 工具 Schema、错误和权限测试。
- 前端交付创建、阶段时间线、环境生命周期、授权和审批 Playwright 测试。

### 11.2 真实环境验收

1. 分别通过本地工作区和 Git 提交构建示例应用，记录源码版本、digest 和交付日志。
2. 在构建、推送、部署和验证阶段模拟断线及后端重启，不产生重复镜像或资源。
3. 推送一个验证失败的新版本，确认旧 UAT 仍可访问且交付不显示成功。
4. 验证办公网授权用户可访问、未授权用户被拦截。
5. 验证公网默认关闭，审批后 TLS 和签名链接可用，过期或撤销后立即拒绝。
6. 验证停止、启动、重启、更新、回滚、日志和通知。
7. Codex、ZCode、Claude Code、Kimi Code 完成协议测试；真实客户端操作验收单独记录，不以模拟结果替代实机结果。

## 12. 实施里程碑

1. **交付内核与本地构建**：工作区、DeliveryRun、固定 UAT、Agent 构建、Harbor、部署验证和基础生命周期。
2. **办公网 UAT 与页面**：AccessGrant、forward-auth、环境详情、访问管理、日志和回滚。
3. **Git 构建与公网访问**：Git Provider、Exposure、审批、TLS、签名凭证、限流和审计。
4. **多客户端与可靠性验收**：Claude Code 适配、故障注入、真实环境和客户端验收。

每个里程碑必须保持现有迁移、镜像、部署和页面功能可用，完整服务端测试、前端构建与 Playwright 套件通过后进入下一阶段。
