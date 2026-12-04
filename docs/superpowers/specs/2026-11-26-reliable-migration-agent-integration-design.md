# TeamWork 可靠迁移与开发智能体接入设计

**日期**：2026-11-26  
**目标形态**：本机单平台实例、多个开发环境、多个开发智能体  
**目标场景**：将 Docker Desktop 中的应用平滑迁移到本项目管理的 Kubernetes，并通过 Codex、ZCode、Kimi Code 的受控适配器参与盘点、推送、部署和验证  
**核心原则**：持久化状态、明确路由、至少一次执行、幂等与结果对账、默认拒绝、高风险操作审批、失败可恢复

## 1. 目标与成功标准

### 1.1 目标

建立一个统一的可靠任务内核，使迁移流程和开发智能体共享相同的项目授权、审批、执行、审计、恢复与验收链路。Docker 源环境在验证完成前保持只读和可回退，不因迁移任务自动停止或删除。

### 1.2 成功标准

- 后端重启后，已绑定 Agent 能使用原凭据恢复连接；无需重新人工绑定。
- 同一用户同时连接 Codex、ZCode、Kimi Code 时，任务只派发给请求指定的环境和具备相应能力的 Agent。
- 任务在派发前持久化；后端重启、WebSocket 断开或 Agent 重启后，任务可恢复为明确状态。
- 重复请求、重复确认和重复回执不会重复产生外部副作用；冲突回执被拒绝并记录审计。
- 外部执行结果未知时先对账，不直接盲目重试；Harbor 推送以实际 artifact/digest 为准，Kubernetes 以实际受管资源为准。
- 迁移具备持久化运行单、逐阶段结果和失败恢复能力；部分成功不会被展示为整体成功。
- 部署成功必须通过资源、初始化 Job、PVC、HTTP/TCP 和业务验证；未通过时禁止进入切换阶段。
- 智能体不能执行任意 shell、读取全局 Harbor 密码、获得集群管理员凭据或自行审批高风险操作。
- 示例 Docker 应用在 kind 真实环境完成迁移试点；旧 Docker 应用保持原状，所有试点资源可精确清理。
- 服务端、前端、Playwright、现有工作流与真实环境验收保持通过。

## 2. 当前基础与主要缺口

### 2.1 可复用能力

- 已有项目级授权、namespace 白名单、会话失效和环境 owner 校验。
- 已有 Harbor 失败关闭、权限同步待对账记录和真实镜像 digest 核验。
- 已有 Kubernetes 清单安全策略及 Secret/PVC/ConfigMap/Job 等资源支持。
- 已有工作站绑定、HTTP/WS 心跳、WebSocket 重连、推送任务和原连接回执校验。
- 已有部署健康检查、审批、审计、通知、preflight 和真实环境验收工具。

### 2.2 必须调整的缺口

- `environmentBinding.ts` 的绑定会话与心跳 Token 仅存在内存中，后端重启后原 Agent 无法继续认证。
- `imagePush.ts` 的任务和 `index.ts` 的待回执任务主要存在内存中，无法区分未执行与执行结果未知。
- 当前按用户选择第一台在线开发机，不能可靠路由到指定 Codex/ZCode/Kimi Code 环境。
- `--agent-type` 目前只是元数据，不是协议版本、能力协商或实际智能体工具接口。
- 清单导入在单个资源失败后仍可能继续写入后续资源，没有迁移级恢复状态。
- 当前健康检查偏资源级，未把初始化 Job 结果和业务检查作为统一迁移门禁。
- 当前前端没有迁移运行单、恢复、对账和阶段审计的统一视图。

## 3. 范围与非目标

### 3.1 第一阶段范围

- Docker/Compose 应用的只读盘点、规范化迁移计划和人工确认。
- 现有镜像推送审批、Kubernetes 清单下发、真实资源和业务验证。
- 通用持久化任务、Agent 身份、显式路由、租约、确认、进度、回执、取消、恢复和对账。
- 面向支持 MCP 的客户端提供 MCP Server；为 Codex、ZCode、Kimi Code 提供共享 CLI 适配入口。
- 示例无状态应用和带测试数据库的应用迁移；数据备份与恢复验证作为显式阶段。
- 前端迁移运行单、任务时间线、失败原因、重试和人工切换确认。
- 故障注入与真实 kind 验收。

### 3.2 非目标

- 不支持平台后端多实例，不引入 PostgreSQL、NATS、Redis 或独立工作流引擎。
- 不自动停止、删除或修改旧 Docker 容器和源数据卷。
- 不自动执行真实生产数据库的停写、切换和回滚；生产切换仍需人工变更流程。
- 不提供任意 shell、文件读取或无限制代码执行工具。
- 不承诺 Docker Compose 任意插件、扩展字段和全部语义可无损自动转换。
- 不宣称分布式 exactly-once；采用至少一次派发、幂等处理和结果对账。
- 未安装或未调用真实厂商客户端时，不宣称已完成该厂商的真人交互验收；必须完成协议和适配器自动化测试，并明确记录实机验证范围。

## 4. 推荐架构与备选方案

### 4.1 采用方案

采用“统一任务内核 + MCP/CLI 适配器 + 工作站 Agent 执行器”：

```text
Codex / ZCode / Kimi Code
        ↓ MCP 或共享 CLI
统一认证、项目授权、参数 Schema、审批
        ↓
持久化 Operation / MigrationRun（SQLite）
        ↓ 显式 environmentId + capability + lease
工作站 Agent（Docker 执行、只读盘点、受控验证）
        ↓
Docker / Harbor / Kubernetes
        ↓
对账、业务验证、审计、通知、人工切换
```

该方案在单实例下运维成本可控，同时把未来迁移到共享数据库和队列所需的任务边界保留下来。

### 4.2 不采用的方案

- 不为每个智能体分别实现权限、重试和恢复逻辑，避免安全与故障语义分叉。
- 第一阶段不把所有操作封装成 Kubernetes Job；本地镜像、工作站文件和 Docker 登录会话仍由工作站 Agent 处理。

## 5. 核心模块边界

### 5.1 Agent Registry

新增服务端 Agent Registry，负责：

- 一次性绑定会话、长期 Agent 凭据哈希、协议版本、能力和最近心跳。
- 认证、轮换、撤销、重连和状态恢复。
- 根据 `environmentId` 查找环境，不再按用户选择第一台在线设备。
- 对公开环境响应隐藏凭据哈希、绑定令牌和认证命令。

`DevEnvironment` 继续作为公开工作站模型；敏感凭据进入独立内部记录，避免现有环境 API 意外泄露。

### 5.2 Operation Orchestrator

新增通用 Operation Orchestrator，统一管理镜像推送、迁移执行和验证任务。路由只负责参数和授权，WebSocket Gateway 只负责传输，不各自维护任务状态。

状态至少包括：

```text
queued
waiting_for_agent
dispatched
acknowledged
running
recovery_pending
reconciling
succeeded
failed
cancelled
```

终态为 `succeeded`、`failed`、`cancelled`；恢复和对账不是终态。

### 5.3 Migration Service

Migration Service 管理 MigrationRun、阶段推进、资源所有权、验证结果和人工门禁。它调用 Operation Orchestrator，不直接通过 WebSocket 派发任务。

### 5.4 Agent Gateway

从 `server/src/index.ts` 中提取 WebSocket Agent 协议处理，保留现有用户广播机制。Gateway 负责：

- 协议解析、大小与频率限制、认证和连接生命周期。
- 将确认、进度和回执交给 Operation Orchestrator。
- 校验原始连接、环境、任务、命令 ID 和当前租约。
- 连接断开时只更新连接状态，不直接把正在执行的外部操作标记为失败。

### 5.5 MCP/CLI 适配器

适配器只做协议转换和结构化输出，不复制服务端权限逻辑。MCP 与 CLI 使用同一组 HTTP API、同一 JSON Schema 和同一错误模型。

## 6. 持久化模型

在现有 SQLite DocumentStore 中新增一个统一的 `reliable-operations-state` 文档，以单次文档写入保证内部状态一致。内容包含版本、Agent 内部记录、Operations、MigrationRuns 和幂等记录。

### 6.1 Agent 内部记录

```ts
interface AgentRuntimeRecord {
  environmentId: string;
  credentialHash: string;
  credentialIssuedAt: string;
  credentialExpiresAt?: string;
  protocolVersion: string;
  capabilities: string[];
  clientType: 'codex' | 'zcode' | 'kimi-code' | 'generic';
  lastSeenAt?: string;
  revokedAt?: string;
}
```

- 原始长期 Token 只在绑定或轮换响应中返回一次。
- 持久化只保存强哈希；认证时使用恒定时间比较。
- 一次性绑定 Token 同样只保存哈希，并持久化到期和消费状态。
- 解绑、用户删除、角色或项目权限变化使相关 Agent 立即失效。

### 6.2 Operation

```ts
interface Operation {
  id: string;
  commandId: string;
  type: 'docker.inventory' | 'image.push' | 'migration.apply' | 'migration.verify';
  projectId: string;
  environmentId?: string;
  executionTarget: 'agent' | 'server';
  migrationRunId?: string;
  status: OperationStatus;
  request: Record<string, unknown>;
  requestHash: string;
  attempt: number;
  maxAttempts: number;
  leaseExpiresAt?: string;
  result?: Record<string, unknown>;
  error?: { code: string; message: string; retryable: boolean };
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
}
```

- 请求和结果不得包含明文密码、Token 或完整 kubeconfig。
- `commandId` 使用加密安全随机值；每次重新派发生成新命令 ID，但 Operation ID 保持不变。
- 日志仅存结构化事件引用或经过脱敏的有限文本，不无限增长主文档。
- 幂等记录保存请求哈希；同键同请求返回原 Operation，同键不同请求返回 409。

### 6.3 MigrationRun

```ts
interface MigrationRun {
  id: string;
  projectId: string;
  environmentId: string;
  name: string;
  source: { kind: 'docker-desktop'; reference: string };
  target: { namespace: string };
  status: 'draft' | 'ready' | 'running' | 'blocked' | 'awaiting_cutover' | 'completed' | 'failed' | 'cancelled';
  currentStage: MigrationStage;
  plan: MigrationPlan;
  stages: MigrationStageResult[];
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}
```

阶段固定为：

```text
inventory → plan → validate → image_push → data_prepare
→ resource_apply → verify → awaiting_cutover → completed
```

`rollback` 是单独受审批操作，不把数据回滚伪装成镜像回滚。

## 7. Agent 协议

协议版本为 `teamwork.agent.v1`。首阶段升级原型协议，测试、文档和工作站 Agent 同步更新，不长期维护无版本协议。

### 7.1 认证与能力

`agent_auth` 携带：

- `environmentId`、原始 Token、`protocolVersion`。
- `clientType`、`capabilities`、Agent 版本和可选 IP。

认证结果返回心跳间隔、服务端时间和接受的协议/能力。版本不兼容或缺少必要能力时返回明确错误。

### 7.2 服务端消息

- `operation_assigned`：Operation ID、命令 ID、类型、受控输入、attempt 和租约到期时间。
- `operation_cancelled`：请求 Agent 停止尚未产生副作用的工作。
- `agent_ping`：连接与任务保活。

### 7.3 Agent 消息

- `operation_ack`：接受或明确拒绝，拒绝包含不支持能力、忙碌等原因。
- `operation_progress`：结构化阶段、时间和租约续期，不携带敏感命令输出。
- `operation_result`：成功或结构化失败、结果摘要和请求哈希。
- `agent_ping`：心跳与当前 Operation ID。

同一个 Agent 同一时间最多执行一个需要独占 Docker/Kubernetes 的 Operation。重复分配同一 Operation 时返回当前状态，不重复执行。

### 7.4 重连与断线

- Agent 使用指数退避加随机抖动，并限制单次的 `auto` WebSocket 故障窗口；需要时允许明确回退 HTTP 心跳。
- 执行中的本地进程在 WebSocket 断开后继续到安全结束点，并缓存最终结果。
- 重连后按 Operation ID 和请求哈希重发结果；服务端返回已接受结果而不重复执行。
- Agent 无法判断外部结果时上报 `unknown`，由服务端进入对账，而不是自行反复推送或部署。

## 8. 租约、恢复与对账

### 8.1 生命周期

1. Operation 在派发前完成持久化。
2. WebSocket 发送成功后记录 `dispatched` 和租约。
3. ACK、进度和心跳按策略延长租约。
4. 连接断开只进入 `recovery_pending`，不立即判断外部副作用失败。
5. 后端启动时扫描非终态任务；过期任务进入 `reconciling`。
6. 对账完成后恢复结果、从安全阶段重试，或标记需要人工处理。

### 8.2 分类型对账

- `image.push`：查询目标 Harbor artifact/digest；已存在且匹配则完成，否则结合错误策略决定是否重试。
- `migration.apply`：按项目、MigrationRun 和资源标识读取 Kubernetes 实际状态；只补齐当前阶段未完成资源。
- `migration.verify`：验证是只读操作，可在新租约下重试。
- `docker.inventory`：盘点是只读操作，可重新执行；结果必须标注来源和时间。

外部系统不可用、结果无法确定或发现非本任务资源冲突时，Operation 保持 `recovery_pending` 或 `reconciling`，所属 MigrationRun 进入 `blocked`；不得盲目重试或自动删除。只有已确认不可恢复或策略明确失败的 Operation 才进入 `failed`。

## 9. 迁移流程与故障行为

### 9.1 只读盘点与计划

盘点输出容器、Compose 项目、镜像、端口、网络、挂载、环境变量键名、依赖和潜在敏感项。秘密只记录键和来源，不输出值。

迁移计划必须明确：

- 源应用和目标项目、namespace。
- 镜像构建/推送映射。
- Deployment、Service、Ingress、PVC、ConfigMap、Secret、Job 的转换结果。
- 不支持字段、数据风险、容量和存储 provisioner 要求。
- 验证方法、人工切换步骤和回退步骤。

计划经有权限用户确认后才能进入写入阶段。

### 9.2 预检

除现有清单安全检查外，增加：

- Agent 在线、协议兼容且具备所需能力。
- 目标项目、namespace、Harbor 项目和权限有效。
- 镜像源、目标镜像和 digest 策略可执行。
- StorageClass、动态 provisioner、PVC 绑定路径和资源配额可用。
- Ingress 控制器、办公网域名和真实访问检查路径可用。
- 数据备份与恢复验证要求已明确。

### 9.3 资源下发

- 当前阶段先完成所有文档策略校验，再按依赖顺序执行。
- 迁移资源统一写入 `teamwork/project-id`、`teamwork/migration-run-id` 和受管标记。
- 单个资源失败后暂停当前阶段，记录已成功和未执行资源，不继续写入依赖它的资源。
- 重试使用相同 MigrationRun 和资源标识，不创建另一套名称。
- 清理和回滚只处理具有匹配所有权标记的资源。

### 9.4 验证与切换

验证门禁至少包括：

- Deployment 副本就绪，Service 和 Endpoint 实际可用。
- PVC Bound，初始化 Job Complete。
- HTTP/TCP 探测和迁移计划声明的业务断言通过。
- 数据库测试环境完成备份、恢复和关键数据校验。
- 办公网 Ingress 返回真实响应，而不仅是资源规格正确。

全部通过后进入 `awaiting_cutover`。第一阶段只生成并记录切换步骤，由管理员人工确认；源 Docker 应用始终保留，源数据不自动修改。

### 9.5 回滚

- 未切换：停止迁移并按所有权清理目标侧未使用资源，源环境不变。
- 已切换：由人工按变更流程切回源环境，再处理目标资源。
- 数据回滚必须使用经过验证的备份和独立审批，不能由智能体自行执行。

## 10. 智能体工具与 API

MCP/CLI 共用以下受控工具：

- `migration_inventory`
- `migration_plan`
- `migration_validate`
- `image_push_request`
- `deployment_apply`
- `migration_status`
- `migration_retry`
- `migration_rollback`

要求：

- 写操作使用项目授权、环境授权和 Idempotency-Key。
- 高风险操作使用现有审批模型，智能体提交人与审批人必须分离。
- 查询接口返回阶段、任务、租约、对账和结构化错误，客户端无需持久保持模型连接。
- 错误至少区分 `unauthorized`、`forbidden`、`invalid_input`、`agent_offline`、`capability_missing`、`conflict`、`recovery_pending`、`upstream_unavailable`。
- MCP 与 CLI 均不暴露任意命令执行、秘密读取、全局 Harbor 密码或集群管理员凭据。
- 厂商差异只在认证启动和工具调用适配层处理，业务语义保持一致。

## 11. 安全与权限

- 复用现有用户、项目、环境和角色校验，所有任务执行时重新验证，而不是只验证创建时。
- Agent 派发 Operation 必须绑定 projectId、environmentId、createdBy 和允许的操作类型；服务端本机 `docker-cli` 使用 `executionTarget=server`，不伪造 environmentId。
- 智能体不能审批自己提交的推送、部署、切换或回滚。
- Agent 默认使用本机已有 Docker 登录会话；第一阶段不新增虚构的短期凭据系统。
- 生产环境继续使用 HTTPS/WSS、Harbor 失败关闭和真实 digest 核验。
- 请求、进度、错误和审计文本统一脱敏；日志中不记录 Token、密码、Secret 值和完整认证命令。
- 对不存在或不可见的迁移、任务、环境采用一致授权行为，避免通过错误差异枚举资源。

## 12. 前端调整

在“应用部署”中增加迁移运行单视图，在“开发环境绑定”中增强 Agent 状态展示，不重新设计整体视觉风格。

迁移视图提供：

- 只读盘点入口和计划风险确认。
- 当前阶段、逐资源结果、Operation 时间线和人工审批状态。
- 失败、等待 Agent、恢复中、对账中和等待切换的明确展示。
- 可执行的重试、取消、下载脱敏报告和人工切换说明。
- 业务验证结果与旧环境保留提示。

环境视图提供：

- 客户端类型、协议版本、能力、当前 Operation 和最近心跳。
- 显式目标环境选择，而非默认第一台在线设备。
- 凭据轮换和解绑确认；页面不显示已有长期 Token。

## 13. 测试与验收

### 13.1 单元和协议测试

先写失败测试，再实现：

- 后端重启后 Agent 原凭据可认证，撤销和轮换后旧凭据失效。
- 同用户三个 Agent 的显式路由、能力不足和跨项目拒绝。
- 创建前持久化、重复 Idempotency-Key、重复 ACK/结果和冲突结果。
- 断线、租约过期、后端重启后的恢复与对账。
- Harbor 已推送但回执丢失时不会重复推送。
- Kubernetes 部分成功后从安全阶段恢复，不越权清理其他资源。
- 无明文秘密进入持久化文档、API 响应、MCP/CLI 输出和审计日志。

### 13.2 故障注入 E2E

使用本机临时端口、独立测试存储、虚构凭据和 kind 示例资源覆盖：

1. Agent 在线时重启后端并恢复心跳。
2. 推送执行期间断开连接，恢复后先对账再完成。
3. 同一用户连接 Codex、ZCode、Kimi Code，任务准确路由。
4. 重复请求、ACK、结果不产生重复副作用。
5. 资源部分失败后恢复同一 MigrationRun。
6. PVC Pending、Job 失败和业务探测失败时禁止切换。
7. Token 过期、跨项目操作和智能体自行审批被拒绝。

### 13.3 回归与真实试点

- 服务端全量 Jest、前端完整 Playwright、前后端构建通过。
- 本地 mock 工作流与真实 `acceptance:real-ready` 通过。
- 在 kind 中分别迁移一个无状态示例和一个带测试数据库的示例。
- 验证迁移报告、审计、资源所有权和精确清理。
- 对 Codex、ZCode、Kimi Code 完成适配器协议测试；仅对实际安装并执行的客户端声明实机通过。

## 14. 实施边界与兼容性

- 保留现有公开业务入口，新增能力通过服务模块和协议版本接入。
- 现有原型 Agent 与新版本一起更新；文档明确 `teamwork.agent.v1`。
- 现有镜像推送内部实现迁移到 Operation Orchestrator 后，现有推送审批和前端行为保持兼容。
- 现有普通清单导入保留；迁移运行单使用带所有权、阶段持久化和恢复能力的增强路径。
- 数据迁移只增加新文档和字段，不删除旧数据；升级前备份 SQLite。
- 不处理与本目标无关的代码质量债务或视觉重构。

## 15. 后续扩展

第一阶段稳定后再评估：

- PostgreSQL、多实例和共享任务队列。
- 真正的蓝绿/灰度流量切换。
- 项目级短期 registry 凭据和工作负载身份。
- 更多数据库的自动备份、恢复和一致性校验。
- 基于 Kubernetes Job 的隔离执行环境。
- 多集群和正式生产数据迁移。
