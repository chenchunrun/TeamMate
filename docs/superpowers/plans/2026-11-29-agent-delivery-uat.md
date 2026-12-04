# TeamWork Agent Delivery and UAT Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让 Codex、ZCode、Claude Code、Kimi Code 通过统一受控接口构建镜像、部署并管理固定 UAT，同时为办公网和公网测试人员提供可撤销的安全访问。

**Architecture:** 以 DeliveryRun 编排一次交付，以 ApplicationEnvironment 保存项目级固定 UAT，以 EnvironmentVersion 保存候选和已验证版本。两种 Build Provider 共用 Operation、Harbor、Kubernetes、审批和对账链路；Access Service 将平台授权实际接入 Ingress，而不是只控制 UI。

**Tech Stack:** TypeScript、Express、React、Zustand、better-sqlite3、现有 Operation Orchestrator、MCP SDK、Docker CLI、Kubernetes、Jest、Playwright。

**Spec:** `docs/superpowers/specs/2026-11-29-agent-delivery-uat-design.md`

## Global Constraints

- 不新增依赖，除非当前 manifest 没有所需能力并先明确说明；优先复用现有库和工具。
- `/api/environments` 保留给开发机；应用环境只使用 `/api/application-environments`。
- 每个项目最多一个 `key=uat` 环境，稳定 Host 为 `uat-<projectId 前 8 位>.<ingressDomain>`。
- 普通 UAT 自动交付必须先通过预检；公网、生产、特权和破坏性操作必须管理员审批。
- Operation 必须先持久化再派发；不承诺分布式 exactly-once，不盲目重试未知副作用。
- 不接受任意 shell、任意 Docker 参数、任意宿主机路径或秘密明文。
- 公网 Exposure 默认 24 小时、最长 7 天；签名链接 10 分钟且一次性；UAT Cookie 最长 4 小时且不超过 Exposure；默认每来源 IP 每环境 60 请求/分钟。
- 本地构建上下文默认上限 200 MiB、构建超时 15 分钟、返回日志上限 64 KiB；环境日志默认 tail 200 行。
- 保留现有迁移和正式数据，不清空数据库，不用测试数据覆盖生产记录。
- 每个任务先写并观察失败测试，再写最小实现；完整回归通过前不得宣称完成。

## Review Focus

- 工作区根目录逃逸、符号链接 Dockerfile、超大上下文和秘密构建输出：必须在 Task 4 测试拒绝和脱敏行为。
- 项目成员关系或 Token scope 变化后继续使用旧凭据：必须在 Task 2 测试当前授权重新计算和立即拒绝。
- 候选版本未就绪、业务验证失败或部分资源已写入：必须在 Task 5 测试旧 `verified` 版本继续服务且交付失败。
- 签名链接重放、过期、错误 Host、Exposure 撤销：必须在 Task 9 测试一次性消费和授权边界。
- 可变 Git 分支、非完整 SHA、未允许仓库、子模块和凭据泄露：必须在 Task 10 测试只允许明确仓库与完整提交。

---

### Task 1: 持久化交付、环境与版本模型

**Files:**
- Modify: `server/src/services/operations/types.ts`
- Modify: `server/src/services/operations/store.ts`
- Test: `server/src/tests/reliability-delivery-store.test.ts`

**Interfaces:**
- Produces: `Workspace`、`DeliveryRun`、`ApplicationEnvironment`、`EnvironmentVersion`、`ReliableOperationsState.workspaces/deliveryRuns/applicationEnvironments/environmentVersions`、`IdempotencyRecord.deliveryRunId?`。
- Later tasks use `reliableOperationsStore.read()` 和 `.update(mutate)`，不得另建内存态真源。

- [ ] **Step 1: 写入失败测试**

创建 `reliability-delivery-store.test.ts`，断言：
- `persists delivery workspaces environments and versions after restart`：写入四种对象后，新 Store 实例逐字段读回。
- `defaults new collections for legacy reliable operation state`：只含 agents/operations/migrationRuns/idempotencyRecords 的旧 JSON 可读取且新集合为空。
- `replays identical delivery idempotency key and rejects a conflicting request`：同键同请求返回原 `deliveryRunId`，同键不同请求抛 409。

- [ ] **Step 2: 运行测试确认按预期失败**

Run: `npm --prefix server test -- --runInBand src/tests/reliability-delivery-store.test.ts`  
Expected: FAIL，原因是新集合和 `deliveryRunId` 尚未定义。

- [ ] **Step 3: 实现模型和向后兼容解析**

在 `types.ts` 按规格定义精确类型；`OperationType` 暂不扩展。`store.ts` 的空状态与解析器为四个集合提供 `[]`，保留旧 agents、bindingSessions、operations、migrationRuns 和幂等记录。`Operation` 增加可选 `deliveryRunId`，供后续 Operation 关联交付。

- [ ] **Step 4: 运行模型与现有持久化测试**

Run: `npm --prefix server test -- --runInBand src/tests/reliability-delivery-store.test.ts src/tests/reliability-store.test.ts`  
Expected: 全部 PASS，旧状态解析不丢字段。

- [ ] **Step 5: Commit**

```bash
git add server/src/services/operations/types.ts server/src/services/operations/store.ts server/src/tests/reliability-delivery-store.test.ts
git commit -m "feat: persist delivery and application environment models"
```

### Task 2: 为持久化 API Token 增加最小授权范围

**Files:**
- Modify: `server/src/services/apiTokens.ts`
- Modify: `server/src/middleware/auth.ts`
- Modify: `server/src/services/accessControl.ts`
- Modify: `server/src/routes/auth.ts`
- Modify: `server/src/types/index.ts`
- Test: `server/src/tests/security-api-token-scopes.test.ts`

**Interfaces:**
- Produces: `ApiTokenScope = 'workspace:write' | 'delivery:write' | 'environment:read' | 'environment:operate' | 'access:request'`、`requireScope(scope)`、`assertApiTokenProject(user, projectId)`。
- `AuthUser.apiToken?` 携带 `scopes?`、`projectIds?`、`clientType?`；未声明 scope 的旧管理员 Token 和 JWT 保持兼容。

- [ ] **Step 1: 写入失败测试**

覆盖：
- `enforces explicit scopes and project ids for agent tokens`：缺少 scope 返回 403，项目外 ID 返回 403。
- `recomputes current project membership on every verification`：撤销成员关系后原 scoped Token 立即无法访问该项目。
- `keeps legacy unscoped admin tokens compatible`：旧记录仍能访问原管理接口。
- 列表接口不返回 tokenHash、原始 Token 或秘密凭据。

- [ ] **Step 2: 运行测试确认失败**

Run: `npm --prefix server test -- --runInBand src/tests/security-api-token-scopes.test.ts`  
Expected: FAIL，原因是 Token 没有 scope/project 限制。

- [ ] **Step 3: 实现 scope 验证和项目过滤**

`ApiTokenService.create` 接受可选 `scopes/projectIds/clientType` 并校验允许值；`verify` 每次读取当前用户和项目成员关系，返回授权元数据。`requireScope` 只限制显式 scoped Token；`assertApiTokenProject` 同时检查 Token 项目集合与当前项目权限。

- [ ] **Step 4: 运行授权回归**

Run: `npm --prefix server test -- --runInBand src/tests/security-api-token-scopes.test.ts src/tests/security-api-tokens.test.ts src/tests/security-auth.test.ts`  
Expected: 全部 PASS。

- [ ] **Step 5: Commit**

```bash
git add server/src/services/apiTokens.ts server/src/middleware/auth.ts server/src/services/accessControl.ts server/src/routes/auth.ts server/src/types/index.ts server/src/tests/security-api-token-scopes.test.ts
git commit -m "feat: add scoped API token authorization"
```

### Task 3: 注册受管工作区

**Files:**
- Create: `server/src/services/workspaces.ts`
- Create: `server/src/routes/workspaces.ts`
- Modify: `server/src/index.ts`
- Test: `server/src/tests/workspace-service.test.ts`

**Interfaces:**
- Consumes: Task 1 `Workspace`，Task 2 `requireScope('workspace:write')` 和 `assertApiTokenProject`。
- Produces: `workspaceService.register/get/revoke`，公开响应隐藏完整 `rootReference`；Task 6 通过 `workspaceService.getForDelivery(id, user)` 读取受控根引用。

- [ ] **Step 1: 写入失败测试**

覆盖：
- `registers a workspace bound to project agent and owner`
- `rejects a workspace for another users agent or outside the token project`
- `revoked workspace cannot create a delivery`
- `public workspace response does not expose the full host path`

- [ ] **Step 2: 运行测试确认失败**

Run: `npm --prefix server test -- --runInBand src/tests/workspace-service.test.ts`  
Expected: FAIL，原因是 WorkspaceService 和路由不存在。

- [ ] **Step 3: 实现工作区服务和路由**

注册输入为 `projectId/environmentId/name/rootReference/defaultDockerfile`；默认 Dockerfile 为 `Dockerfile`。仅保存引用，不在注册时读取文件。`GET /api/workspaces/:id` 返回脱敏对象，`DELETE` 执行软撤销，`POST /api/workspaces/register` 使用 scope 和项目/Agent owner 校验。

- [ ] **Step 4: 运行工作区与授权测试**

Run: `npm --prefix server test -- --runInBand src/tests/workspace-service.test.ts src/tests/security-api-token-scopes.test.ts`  
Expected: 全部 PASS。

- [ ] **Step 5: Commit**

```bash
git add server/src/services/workspaces.ts server/src/routes/workspaces.ts server/src/index.ts server/src/tests/workspace-service.test.ts
git commit -m "feat: register controlled build workspaces"
```

### Task 4: 工作站 Agent 执行受控镜像构建

**Files:**
- Modify: `server/src/services/operations/types.ts`
- Modify: `server/src/services/agentGateway.ts`
- Modify: `server/src/services/agentRegistry.ts`
- Modify: `tools/workstation-agent.mjs`
- Modify: `tools/agent-protocol.mjs`
- Test: `server/src/tests/reliability-workstation-agent.test.ts`

**Interfaces:**
- Produces: `OperationType 'image.build'`、Agent capability `image.build`、`executeBuildOperation(operation, runCommandFn)`。
- BuildResult 包含 `sourceImage/contextDigest/sourceRevision/logs`；后续 Delivery Service 只接受该结构。

- [ ] **Step 1: 写入失败测试**

在现有 Agent 测试中增加：
- `builds a controlled image and returns context metadata`：断言 Docker CLI 参数仅含受控 `build --file --tag` 和可选 `--target`。
- `rejects dockerfile escapes symlinks and nonregistered roots`：绝对路径、`..`、符号链接逃逸均失败。
- `rejects oversized build contexts and redacts build logs`：超过 200 MiB 拒绝，日志上限 64 KiB 且秘密模式被脱敏。
- `does not execute a second build for an identical finished operation`：重放结果使用缓存。

- [ ] **Step 2: 运行测试确认失败**

Run: `npm --prefix server test -- --runInBand src/tests/reliability-workstation-agent.test.ts`  
Expected: FAIL，原因是 `image.build` 不受支持。

- [ ] **Step 3: 实现受控构建执行器**

使用参数数组调用 `docker build`，不经过 shell。解析并 realpath 工作区和 Dockerfile，只允许工作区内部文件；校验上下文大小、15 分钟超时和日志上限。通过 `image.build` capability 路由，不支持该能力的 Agent 明确拒绝。协议版本继续为 `teamwork.agent.v1`。

- [ ] **Step 4: 运行 Agent 与协议回归**

Run: `npm --prefix server test -- --runInBand src/tests/reliability-workstation-agent.test.ts src/tests/reliability-agent-gateway.test.ts src/tests/reliability-agent-registry.test.ts`  
Expected: 全部 PASS。

- [ ] **Step 5: Commit**

```bash
git add server/src/services/operations/types.ts server/src/services/agentGateway.ts server/src/services/agentRegistry.ts tools/workstation-agent.mjs tools/agent-protocol.mjs server/src/tests/reliability-workstation-agent.test.ts
git commit -m "feat: build images through controlled workstation agents"
```

### Task 5: 固定 UAT 环境、版本验证与生命周期

**Files:**
- Create: `server/src/services/applicationEnvironments/service.ts`
- Create: `server/src/services/applicationEnvironments/manifests.ts`
- Create: `server/src/services/applicationEnvironments/verification.ts`
- Modify: `server/src/services/k8s/manifests.ts`
- Modify: `server/src/services/k8s/policy.ts`
- Test: `server/src/tests/application-environment-service.test.ts`
- Test: `server/src/tests/application-environment-recovery.test.ts`

**Interfaces:**
- Consumes: Task 1 环境/版本模型和现有 K8s provider。
- Produces: `getOrCreateUat`、`createCandidateVersion`、`applyAndVerifyVersion`、`restartEnvironment`、`stopEnvironment`、`startEnvironment`、`getEnvironmentLogs`。

- [ ] **Step 1: 写入失败测试**

覆盖：
- `creates one stable uat environment per project`：重复调用返回同一 namespace/Host。
- `keeps the previous verified version when candidate verification fails`：旧版本和 Service 后端不变，候选失败。
- `reconciles only owned unfinished resources after an apply interruption`：不删除或覆盖其他环境资源。
- `stop preserves versions storage and host while start restores the latest verified version`。
- `logs are project scoped and limited to 200 lines`。

- [ ] **Step 2: 运行测试确认失败**

Run: `npm --prefix server test -- --runInBand src/tests/application-environment-service.test.ts src/tests/application-environment-recovery.test.ts`  
Expected: FAIL，原因是 EnvironmentService 不存在。

- [ ] **Step 3: 实现固定环境和版本服务**

首次创建使用项目第一个允许 namespace；Host 使用全局约束格式。资源标注 `teamwork/application-environment-id` 和 `teamwork/delivery-run-id`。滚动更新保持旧副本至候选就绪；验证复用现有部署/PVC/Job/HTTP/TCP 检查，只有全部通过才标记 `verified`。停止不删除 PVC、版本或 Host。

- [ ] **Step 4: 运行环境及 K8s 策略回归**

Run: `npm --prefix server test -- --runInBand src/tests/application-environment-service.test.ts src/tests/application-environment-recovery.test.ts src/tests/security-k8s-policy.test.ts src/tests/migration-kubernetes.test.ts src/tests/migration-verification.test.ts`  
Expected: 全部 PASS。

- [ ] **Step 5: Commit**

```bash
git add server/src/services/applicationEnvironments server/src/services/k8s/manifests.ts server/src/services/k8s/policy.ts server/src/tests/application-environment-service.test.ts server/src/tests/application-environment-recovery.test.ts
git commit -m "feat: manage fixed uat environments and verified versions"
```

### Task 6: 本地构建交付编排与 Delivery API

**Files:**
- Create: `server/src/services/delivery/types.ts`
- Create: `server/src/services/delivery/agentDocker.ts`
- Create: `server/src/services/delivery/service.ts`
- Create: `server/src/routes/deliveries.ts`
- Modify: `server/src/index.ts`
- Test: `server/src/tests/delivery-service.test.ts`

**Interfaces:**
- Consumes: Task 2 scope、Task 3 Workspace、Task 4 BuildResult、Task 5 EnvironmentService。
- Produces: `BuildProvider`、`AgentDockerBuildProvider`、`deliveryService.createDelivery/getDelivery/listDeliveries/syncDelivery/cancelDelivery/retryDelivery/rollbackDelivery`。

- [ ] **Step 1: 写入失败测试**

覆盖：
- `runs build push deploy verify and returns the stable uat URL`
- `replays an identical create request and rejects a conflicting idempotency key`
- `does not touch the environment when build or push fails`
- `resumes from the last safe stage after backend restart without duplicate operations`
- `cancel prevents later stages and retry resumes only retryable failures`
- `rollback creates a new delivery for an already verified digest and never rolls back PVC data`
- `emits project scoped notifications and audit records for delivery success failure and rollback`

- [ ] **Step 2: 运行测试确认失败**

Run: `npm --prefix server test -- --runInBand src/tests/delivery-service.test.ts`  
Expected: FAIL，原因是 DeliveryService 不存在。

- [ ] **Step 3: 实现本地 Provider 与交付状态机**

`BuildProvider.start(run): Promise<Operation>` 返回已持久化 Operation。Agent Provider 根据 Workspace 创建 `image.build`；DeliveryService 在 `syncDelivery` 中依次处理构建、现有 `image.push`、候选版本和验证。推送前复用 `runPushPrecheck`，通过项目授权后执行普通 UAT 推送，不走管理员重复审批。`POST /api/deliveries` 返回 202，其余接口按规格实现。交付成功、失败和回滚写入项目范围通知与活动审计，不记录秘密。

- [ ] **Step 4: 运行交付与恢复测试**

Run: `npm --prefix server test -- --runInBand src/tests/delivery-service.test.ts src/tests/reliability-operations.test.ts src/tests/application-environment-recovery.test.ts`  
Expected: 全部 PASS，Operation 与 DeliveryRun 的关联可恢复。

- [ ] **Step 5: Commit**

```bash
git add server/src/services/delivery server/src/routes/deliveries.ts server/src/index.ts server/src/tests/delivery-service.test.ts
git commit -m "feat: orchestrate local agent deliveries to fixed uat"
```

### Task 7: 应用环境 API 与多客户端受控工具

**Files:**
- Create: `server/src/routes/applicationEnvironments.ts`
- Modify: `server/src/index.ts`
- Modify: `tools/agent-contracts.mjs`
- Modify: `tools/agent-adapter.mjs`
- Modify: `tools/mcp-server.mjs`
- Modify: `tools/workstation-agent.mjs`
- Modify: `server/src/services/agentRegistry.ts`
- Test: `server/src/tests/application-environment-api.test.ts`
- Test: `server/src/tests/agent-delivery-adapters.test.ts`

**Interfaces:**
- Consumes: Task 5 生命周期接口、Task 6 Delivery API、Task 2 scope。
- Produces: 工作区、交付和环境生命周期共 11 个 MCP 工具，以及 `claude-code` 客户端类型；现有 8 个迁移工具保持兼容，访问工具由 Task 8/9 补齐。

- [ ] **Step 1: 写入失败测试**

覆盖：
- `environment lifecycle routes enforce project scope and never return secret values`
- `developer workstation routes and application environment routes remain distinct`
- `delivery tools expose identical schemas errors and redaction for codex zcode claude-code and kimi-code`
- `read-only tools cannot call restart stop start or rollback without the required scope`

- [ ] **Step 2: 运行测试确认失败**

Run: `npm --prefix server test -- --runInBand src/tests/application-environment-api.test.ts src/tests/agent-delivery-adapters.test.ts`  
Expected: FAIL，原因是新路由、工具和客户端类型不存在。

- [ ] **Step 3: 实现环境路由和适配器映射**

环境路由调用 Task 5 服务并使用 `environment:read/operate` scope；MCP inputSchema 与 HTTP 请求一致。`runAgentTool` 只做映射和状态轮询，不复制权限逻辑。AgentRegistry、协议和 `AGENT_CLIENTS` 增加 `claude-code`，现有 `kimi` 别名保持不变。

- [ ] **Step 4: 运行适配器和原迁移回归**

Run: `npm --prefix server test -- --runInBand src/tests/application-environment-api.test.ts src/tests/agent-delivery-adapters.test.ts src/tests/agent-adapters.test.ts src/tests/migration-service.test.ts`  
Expected: 全部 PASS。

- [ ] **Step 5: Commit**

```bash
git add server/src/routes/applicationEnvironments.ts server/src/index.ts tools/agent-contracts.mjs tools/agent-adapter.mjs tools/mcp-server.mjs tools/workstation-agent.mjs server/src/services/agentRegistry.ts server/src/tests/application-environment-api.test.ts server/src/tests/agent-delivery-adapters.test.ts
git commit -m "feat: expose delivery and uat tools to coding agents"
```

### Task 8: 办公网 AccessGrant 与 Ingress forward-auth

**Files:**
- Modify: `server/src/services/persistence/documentStore.ts`
- Create: `server/src/services/applicationEnvironments/accessStore.ts`
- Create: `server/src/services/applicationEnvironments/accessService.ts`
- Create: `server/src/routes/access.ts`
- Modify: `server/src/index.ts`
- Modify: `server/src/services/applicationEnvironments/manifests.ts`
- Modify: `server/src/services/k8s/policy.ts`
- Modify: `tools/agent-contracts.mjs`
- Modify: `tools/agent-adapter.mjs`
- Modify: `tools/mcp-server.mjs`
- Test: `server/src/tests/security-application-access.test.ts`
- Test: `server/src/tests/agent-delivery-adapters.test.ts`

**Interfaces:**
- Consumes: Task 1 ApplicationEnvironment、Task 5 Ingress manifest。
- Produces: `AccessGrant`、`applicationAccessService.grant/revoke/authorizeOffice`、`POST /api/access/authorize`、AccessGrant 管理路由和第 12 个工具 `environment_access_get`。

- [ ] **Step 1: 写入失败测试**

覆盖：
- `environment creator receives the initial tester grant`
- `valid session and active grant return 200 while missing login returns 401 and missing grant returns 403`
- `expired revoked and cross-environment grants are denied`
- `forward auth configuration rejects user supplied or external authorize URLs`
- `public grant responses do not expose user tokens or cookie values`
- `environment_access_get returns only environments visible to the caller`

- [ ] **Step 2: 运行测试确认失败**

Run: `npm --prefix server test -- --runInBand src/tests/security-application-access.test.ts`  
Expected: FAIL，原因是 AccessGrant 和 forward-auth 不存在。

- [ ] **Step 3: 实现授权存储和 forward-auth**

新增 `application-access-state` 文档。创建环境时为创建者生成初始 tester grant。鉴权路由在全局 authMiddleware 前注册，读取现有会话和原始环境/Host，返回 200/401/403。真实模式要求管理员配置内部 `PLATFORM_ACCESS_AUTHORIZE_URL`，Ingress 只接受该固定值，不接受用户提供的 auth-url。MCP/CLI 增加 `environment_access_get`，只返回当前用户可见环境和授权状态。

- [ ] **Step 4: 运行访问控制与 Ingress 回归**

Run: `npm --prefix server test -- --runInBand src/tests/security-application-access.test.ts src/tests/security-k8s-policy.test.ts src/tests/application-environment-service.test.ts src/tests/agent-delivery-adapters.test.ts`  
Expected: 全部 PASS。

- [ ] **Step 5: Commit**

```bash
git add server/src/services/persistence/documentStore.ts server/src/services/applicationEnvironments server/src/routes/access.ts server/src/index.ts server/src/services/k8s/policy.ts tools/agent-contracts.mjs tools/agent-adapter.mjs tools/mcp-server.mjs server/src/tests/security-application-access.test.ts server/src/tests/agent-delivery-adapters.test.ts
git commit -m "feat: authorize office uat access at ingress"
```

### Task 9: 公网 Exposure 审批与一次性分享凭证

**Files:**
- Modify: `server/src/services/applicationEnvironments/accessStore.ts`
- Modify: `server/src/services/applicationEnvironments/accessService.ts`
- Modify: `server/src/routes/access.ts`
- Modify: `server/src/routes/applicationEnvironments.ts`
- Modify: `server/src/index.ts`
- Modify: `tools/agent-contracts.mjs`
- Modify: `tools/agent-adapter.mjs`
- Modify: `tools/mcp-server.mjs`
- Test: `server/src/tests/security-public-exposure.test.ts`
- Test: `server/src/tests/agent-delivery-adapters.test.ts`

**Interfaces:**
- Consumes: Task 8 AccessGrant/Exposure 存储和 forward-auth。
- Produces: `requestPublicExposure/approvePublicExposure/revokePublicExposure/createShareLink/exchangeShareToken/authorizePublic`、每环境每 IP 60 请求/分钟限制，以及第 13 个工具 `environment_access_request`。

- [ ] **Step 1: 写入失败测试**

覆盖：
- `public exposure is inactive until an admin approves it with TLS`
- `a 10 minute link is single use and sets a four hour environment scoped HttpOnly cookie`
- `replayed expired wrong-host and revoked tokens are rejected`
- `cookie cannot access another environment or any platform management API`
- `rate limiter returns 429 after 60 requests from one IP in one minute`
- `environment_access_request requires access request scope and public changes emit audit records`

- [ ] **Step 2: 运行测试确认失败**

Run: `npm --prefix server test -- --runInBand src/tests/security-public-exposure.test.ts`  
Expected: FAIL，原因是 Exposure 和分享凭证流程不存在。

- [ ] **Step 3: 实现公网审批、签名交换与撤销**

使用现有 JWT 库，audience 固定 `teamwork-uat-share`，jti 哈希持久化并只能消费一次。Cookie 名包含环境 ID，HttpOnly、SameSite=Strict、生产 Secure，maxAge 取 4 小时与 Exposure 剩余时间的较小值。分享链接和 Cookie 均绑定精确 Host；撤销同时使未消费 jti 和已发 Cookie 失效。MCP/CLI 增加 `environment_access_request`，公网申请、审批和撤销写入项目范围通知与活动审计。

- [ ] **Step 4: 运行公网与办公网访问回归**

Run: `npm --prefix server test -- --runInBand src/tests/security-public-exposure.test.ts src/tests/security-application-access.test.ts src/tests/agent-delivery-adapters.test.ts`  
Expected: 全部 PASS。

- [ ] **Step 5: Commit**

```bash
git add server/src/services/applicationEnvironments server/src/routes/access.ts server/src/routes/applicationEnvironments.ts server/src/index.ts tools/agent-contracts.mjs tools/agent-adapter.mjs tools/mcp-server.mjs server/src/tests/security-public-exposure.test.ts server/src/tests/agent-delivery-adapters.test.ts
git commit -m "feat: add revocable public uat exposure"
```

### Task 10: Git 提交构建 Provider

**Files:**
- Create: `server/src/services/delivery/gitRunner.ts`
- Modify: `server/src/services/delivery/service.ts`
- Modify: `tools/workstation-agent.mjs`
- Modify: `server/src/services/agentRegistry.ts`
- Test: `server/src/tests/delivery-git-runner.test.ts`
- Test: `server/src/tests/reliability-workstation-agent.test.ts`

**Interfaces:**
- Consumes: Task 4 受控构建执行器和 Task 6 `BuildProvider`。
- Produces: `GitBuildProvider implements BuildProvider`，使用管理员指定的 `GIT_RUNNER_ENVIRONMENT_ID` 和 `GIT_REPOSITORY_ALLOWLIST`。

- [ ] **Step 1: 写入失败测试**

覆盖：
- `builds only an allowed repository at a full forty character commit sha`
- `rejects mutable branches unsupported hosts and repositories outside the allowlist`
- `does not pass git credentials to logs subprocess environments or operation results`
- `submodules remain disabled and build contexts are cleaned after completion`
- `git and agent builds produce the same BuildResult and downstream delivery state`

- [ ] **Step 2: 运行测试确认失败**

Run: `npm --prefix server test -- --runInBand src/tests/delivery-git-runner.test.ts src/tests/reliability-workstation-agent.test.ts`  
Expected: FAIL，原因是 `git-runner` Provider 未实现。

- [ ] **Step 3: 实现受信 Git Runner**

真实模式必须配置专用 runner 环境和仓库白名单。使用参数数组执行 Git/Docker，不使用 shell；克隆到每次交付独立临时目录并 checkout 完整 SHA，禁用子模块，完成后清理。`credentialRef` 只解析为 runner 本地受管凭据，不能随 Operation 请求或结果传输。

- [ ] **Step 4: 运行 Git 与本地交付回归**

Run: `npm --prefix server test -- --runInBand src/tests/delivery-git-runner.test.ts src/tests/reliability-workstation-agent.test.ts src/tests/delivery-service.test.ts`  
Expected: 全部 PASS。

- [ ] **Step 5: Commit**

```bash
git add server/src/services/delivery/gitRunner.ts server/src/services/delivery/service.ts tools/workstation-agent.mjs server/src/services/agentRegistry.ts server/src/tests/delivery-git-runner.test.ts server/src/tests/reliability-workstation-agent.test.ts
git commit -m "feat: build deliveries from pinned git commits"
```

### Task 11: 交付中心前端

**Files:**
- Create: `src/components/delivery/DeliveryCenter.tsx`
- Create: `src/components/delivery/DeliveryCreateDialog.tsx`
- Create: `src/components/delivery/DeliveryRunDetail.tsx`
- Modify: `src/lib/api.ts`
- Modify: `src/types/index.ts`
- Modify: `src/components/layout/Sidebar.tsx`
- Modify: `src/App.tsx`
- Test: `tests/delivery.spec.ts`

**Interfaces:**
- Consumes: Task 3 工作区 API、Task 6 Delivery API。
- Produces: 交付创建、列表、详情、取消、重试和回滚界面；Task 12 在同一交付中心增加 UAT 页签。

- [ ] **Step 1: 写入失败 Playwright 测试**

使用页面路由拦截提供完整 DeliveryRun fixture，覆盖：
- `creates a delivery and displays its id status and stable environment`
- `shows build push deploy verify stages and redacted logs without secret values`
- `retries retryable failures and cancels active deliveries without duplicate submissions`
- `creates a rollback as a new delivery rather than editing history`
- 390px 视口下表单和卡片无横向溢出。

- [ ] **Step 2: 运行测试确认失败**

Run: `STORE_PERSISTENCE=false PLAYWRIGHT_CHROME_EXECUTABLE_PATH='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' npx playwright test tests/delivery.spec.ts --workers=1`  
Expected: FAIL，原因是交付中心入口和页面不存在。

- [ ] **Step 3: 实现交付页面和 API 类型**

新增独立“交付中心”导航与 lazy module。创建表单区分 workspace/Git，但不接受原始凭据；列表明确 queued/building/pushing/deploying/verifying/succeeded/failed/blocked/cancelled。详情轮询只读状态，按钮按状态禁用，错误保持可见，成功后更新运行单而非伪造进度。

- [ ] **Step 4: 运行交付页面及现有前端回归**

Run: `STORE_PERSISTENCE=false PLAYWRIGHT_CHROME_EXECUTABLE_PATH='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' npx playwright test tests/delivery.spec.ts tests/migration.spec.ts --workers=1`  
Expected: 全部 PASS。

- [ ] **Step 5: Commit**

```bash
git add src/components/delivery src/lib/api.ts src/types/index.ts src/components/layout/Sidebar.tsx src/App.tsx tests/delivery.spec.ts
git commit -m "feat: add delivery center for coding agents"
```

### Task 12: UAT 环境与访问管理前端

**Files:**
- Create: `src/components/delivery/ApplicationEnvironmentDetail.tsx`
- Create: `src/components/delivery/AccessManager.tsx`
- Modify: `src/components/delivery/DeliveryCenter.tsx`
- Modify: `src/lib/api.ts`
- Modify: `src/types/index.ts`
- Test: `tests/application-environment.spec.ts`

**Interfaces:**
- Consumes: Task 5 生命周期、Task 8 AccessGrant、Task 9 Exposure API。
- Produces: 固定 UAT 状态卡、版本历史、日志、启停重启、测试授权、公网申请/审批/撤销界面。

- [ ] **Step 1: 写入失败 Playwright 测试**

覆盖：
- `shows current and desired versions health replicas and stable URLs`
- `restarts stops and starts the environment with confirmation and refreshed status`
- `adds expires and revokes tester grants without displaying cookies`
- `requests public exposure and shows pending active expired and revoked states`
- `admin approval requires TLS and never exposes signed token material in logs`
- 移动端环境卡片和操作区保持可读。

- [ ] **Step 2: 运行测试确认失败**

Run: `STORE_PERSISTENCE=false PLAYWRIGHT_CHROME_EXECUTABLE_PATH='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' npx playwright test tests/application-environment.spec.ts --workers=1`  
Expected: FAIL，原因是环境与访问管理界面不存在。

- [ ] **Step 3: 实现环境与访问组件**

明确区分 current/desired version 和 ready/degraded/stopped/updating/blocked；停止、公网审批和撤销使用确认对话框。日志最多显示 200 行且自动脱敏；签名链接只在创建成功时显示一次，页面刷新后不得恢复明文。

- [ ] **Step 4: 运行环境和完整前端套件**

Run: `STORE_PERSISTENCE=false PLAYWRIGHT_CHROME_EXECUTABLE_PATH='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' npx playwright test --workers=1`  
Expected: 现有与新增测试全部 PASS。

- [ ] **Step 5: Commit**

```bash
git add src/components/delivery src/lib/api.ts src/types/index.ts tests/application-environment.spec.ts
git commit -m "feat: manage uat environments and tester access"
```

### Task 13: 真实环境验收、文档与全量回归

**Files:**
- Create: `tools/delivery-uat-smoke.mjs`
- Create: `tools/fixtures/uat-demo/Dockerfile`
- Create: `tools/fixtures/uat-demo/server.mjs`
- Modify: `docs/平台操作手册.md`
- Modify: `README.md`

**Interfaces:**
- Consumes: 前面全部任务。
- Produces: 可重复执行的本地/Git 构建验收脚本、操作文档和实际验证记录；不生成未经证实的客户端成功声明。

- [ ] **Step 1: 编写真实 smoke 与最小示例应用**

示例应用只提供 `/` 和 `/health`，不读取秘密。脚本使用独立运行单和幂等前缀，验证构建、digest、UAT HTTP、停止/启动、回滚、办公网拒绝、公网审批与撤销；默认不执行公网开放，必须显式传参并经过管理员审批。

- [ ] **Step 2: 执行真实 smoke 并处理发现的问题**

Run: `node tools/delivery-uat-smoke.mjs`  
Expected: 输出交付 ID、digest、UAT 验证、旧版本保活和恢复结果。若失败，回到拥有该行为的 Task，先补失败测试再修生产代码；不得放宽 smoke 断言或清理正式数据掩盖失败。

- [ ] **Step 3: 更新操作文档**

在操作手册和 README 记录 Codex、ZCode、Claude Code、Kimi Code 的配置、两种构建、固定 UAT、办公网授权、公网审批和真实验证范围。未实际执行的 Git、公网或厂商客户端项目明确标为未验证，不用 mock 结果替代。

- [ ] **Step 4: 执行全量验证**

Run:
```bash
npm --prefix server test -- --runInBand
npm run build
STORE_PERSISTENCE=false PLAYWRIGHT_CHROME_EXECUTABLE_PATH='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' npx playwright test --workers=1
node tools/delivery-uat-smoke.mjs
```
Expected: Jest、构建、Playwright 和真实 smoke 全部通过；如有环境限制，明确列出未验证项。

- [ ] **Step 5: 检查产物并 Commit**

Run: `git diff --check && git status --short`  
Expected: 无 whitespace 错误；删除本次运行产生且不需要的日志、临时构建目录和测试输出，不删除正式运行单或用户数据。

```bash
git add tools/delivery-uat-smoke.mjs tools/fixtures/uat-demo docs/平台操作手册.md README.md
git commit -m "test: verify agent delivery and uat end to end"
```
