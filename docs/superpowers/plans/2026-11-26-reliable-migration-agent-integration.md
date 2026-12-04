# Reliable Migration and Agent Integration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在本机单实例 TeamWork 中实现可恢复的 Docker→Kubernetes 迁移、可靠的 Codex/ZCode/Kimi Code 接入和可验证的故障恢复闭环。

**Architecture:** 以 SQLite 中的 `reliable-operations-state` 为唯一 Operation/MigrationRun 状态源，Agent Registry 管理凭据和能力，Operation Orchestrator 管理幂等、租约和恢复，Agent Gateway 只处理 WebSocket 传输。Migration Service、现有镜像推送、MCP/CLI 适配器和前端均复用该内核。

**Tech Stack:** TypeScript、Express、ws、better-sqlite3、Zustand、React、Playwright、Jest、Node.js 内置 crypto/child_process；MCP 使用已核实支持 Node `>=18` 的 `@modelcontextprotocol/sdk@1.32.2`。

**Spec:** `docs/superpowers/specs/2026-11-26-reliable-migration-agent-integration-design.md`

## Global Constraints

- 第一阶段只支持本机单平台实例，不引入 PostgreSQL、NATS、Redis 或独立工作流引擎。
- 使用至少一次执行、幂等处理和结果对账，不宣称 exactly-once。
- Agent 协议版本固定为 `teamwork.agent.v1`；客户端标识为 `codex`、`zcode`、`kimi-code`、`generic`。
- 不提供任意 shell，不自动停止、删除或修改旧 Docker 容器和源数据卷，不自动切换真实生产数据。
- 除绑定或轮换响应一次性返回原始 Agent Token 外，不明文持久化或输出 Token、密码、Secret 值、完整 kubeconfig、全局 Harbor 凭据。
- Agent 派发 Operation 必须绑定 `projectId`、`environmentId`、`createdBy`；服务端本机 `docker-cli` 使用 `executionTarget=server`，不得伪造工作站环境。创建和执行时都重新授权，智能体不能审批自己的操作。
- 外部结果未知时先对账；不得盲目重试、继续依赖资源或清理非本任务资源。
- 保留当前工作区已有修改，不通过 reset、checkout 或清理命令覆盖它们；只有用户明确要求时才执行 git commit。
- 每个行为变更先写并运行失败测试；完成时运行完整服务端测试、前端 Playwright、前后端构建和现有工作流。

## Review Focus

- Token 丢失、过期、轮换和后端重启：Task 2/4 必须验证恢复原凭据、撤销拒绝和绑定 Token 只能消费一次。
- 同幂等键不同请求、同 Operation 冲突回执：Task 3/4 必须返回 409/结构化错误且不执行副作用。
- Docker/Harbor/Kubernetes 已产生副作用但回执丢失：Task 3/4/7 必须先对账，禁止直接重复执行。
- 同用户多个 Agent、错误能力和跨项目环境：Task 4 必须只派发给指定且具备能力的环境。
- 环境变量、HTTP/TCP 探测和日志中的 SSRF/秘密泄露：Task 5/6/7/8 必须验证值脱敏且探测目标只能来自目标 namespace 的 Service/Ingress。

## File Structure

- `server/src/services/operations/`：状态类型、持久化 Store、Operation 状态机。
- `server/src/services/agentRegistry.ts`：绑定、凭据、能力和心跳；`environmentBinding.ts` 保留为兼容 facade。
- `server/src/services/agentGateway.ts`：`teamwork.agent.v1` WebSocket 协议；`index.ts` 只保留服务器组装。
- `server/src/services/migrations/`：盘点、计划、MigrationRun、验证和恢复。
- `server/src/routes/migrations.ts`：迁移 API；现有 images/deployments/environments 路由保留并接入新内核。
- `tools/workstation-agent.mjs`：可靠 Agent 客户端；`tools/agent-adapter.mjs` 与 `tools/mcp-server.mjs` 共用工具协议。
- `src/components/deployment/MigrationCenter.tsx`：迁移运行单；环境页只增加 Agent 状态和显式路由信息。
- `server/src/tests/`、`tests/`、`tools/`：单元、协议、Playwright 和故障验收。

---

### Task 1: 可靠状态模型与 SQLite 持久化

**Files:**
- Create: `server/src/services/operations/types.ts`
- Create: `server/src/services/operations/store.ts`
- Modify: `server/src/services/persistence/documentStore.ts`
- Test: `server/src/tests/reliability-store.test.ts`

**Interfaces:**
- Consumes: 现有 `loadDocument`、`saveDocument` 和 SQLite DocumentStore。
- Produces: `Operation`、`MigrationRun`、`AgentRuntimeRecord`、`ReliableOperationsState`；`ReliableOperationsStore.read()`、`ReliableOperationsStore.update<T>(mutate: (state: ReliableOperationsState) => T): T`；生产单例 `reliableOperationsStore`。

- [ ] **Step 1: 写失败测试**

验证空状态返回 `version: 1` 和四个空集合；update 后可由新 Store 实例读回；损坏 JSON 抛出明确错误；Agent 记录只允许持久化 `credentialHash`，不得出现 `token`、`plainTextToken` 或原始凭据字段。测试通过注入 `load/save` 函数使用内存文本，不连接真实数据库。

- [ ] **Step 2: 运行测试确认失败**

Run: `npm --prefix server test -- --runInBand src/tests/reliability-store.test.ts`  
Expected: FAIL，因为模块和 `reliable-operations-state` 尚不存在。

- [ ] **Step 3: 实现模型和持久化**

在 DocumentStore 注册 `reliable-operations-state`。Store 默认使用该文档，测试可注入持久化函数；每次 update 深拷贝、执行 mutator、完整序列化并返回结果。状态集合固定为 `agents`、`operations`、`migrationRuns`、`idempotencyRecords`。

- [ ] **Step 4: 运行测试确认通过**

Run: `npm --prefix server test -- --runInBand src/tests/reliability-store.test.ts`  
Expected: 全部 PASS，随后服务端完整 Jest 不出现既有回归。

### Task 2: Agent 凭据、绑定恢复与能力注册

**Files:**
- Create: `server/src/services/agentRegistry.ts`
- Modify: `server/src/services/environmentBinding.ts`
- Modify: `server/src/types/index.ts`
- Modify: `server/src/routes/environments.ts`
- Modify: `server/src/routes/environmentPublic.ts`
- Test: `server/src/tests/reliability-agent-registry.test.ts`

**Interfaces:**
- Consumes: Task 1 的 `reliableOperationsStore` 和 AgentRuntimeRecord。
- Produces: `agentRegistry.authenticate(input)`、`rotateCredential(environmentId)`、`revoke(environmentId)`、`heartbeat(input)`、`capabilities(environmentId)`；认证结果包含环境、协议、clientType 和 capabilities，不包含哈希。

- [ ] **Step 1: 写失败测试**

覆盖后端重启等价的新 Registry 实例仍可用原 Token；绑定 Token 重放/过期被拒绝；轮换和解绑后旧 Token 被拒绝；`codex`、`zcode`、`kimi-code` 能力原样注册；环境公开响应和 heartbeat diagnostics 不含 Token/哈希。

- [ ] **Step 2: 运行测试确认失败**

Run: `npm --prefix server test -- --runInBand src/tests/reliability-agent-registry.test.ts`  
Expected: FAIL，因为 Agent Registry 和持久化凭据不存在。

- [ ] **Step 3: 实现 Registry 并保持绑定兼容**

使用 `randomBytes(32)` 生成原始 Token、SHA-256 哈希和 `timingSafeEqual`；原始长期 Token 只在绑定/轮换响应出现一次。`environmentBinding.ts` 将现有公开方法委托给 Registry，保留现有路由调用；新增 owner/admin 轮换入口。心跳必须更新持久化最近时间和能力。

- [ ] **Step 4: 运行 Registry 与现有环境测试**

Run: `npm --prefix server test -- --runInBand src/tests/reliability-agent-registry.test.ts src/tests/security-auth.test.ts src/tests/api.test.ts`  
Expected: 全部 PASS。

### Task 3: Operation 状态机、幂等、租约和恢复

**Files:**
- Create: `server/src/services/operations/orchestrator.ts`
- Create: `server/src/services/operations/reconciliation.ts`
- Test: `server/src/tests/reliability-operations.test.ts`

**Interfaces:**
- Consumes: Task 1 Store、Task 2 Agent Registry。
- Produces: `createOperation(input)`、`getOperation(id)`、`acknowledgeOperation`、`progressOperation`、`completeOperation`、`failOperation`、`recoverOperations()`、`setDispatcher()`、`setReconciler()`。

- [ ] **Step 1: 写失败测试**

覆盖创建前持久化、同键同请求返回原 Operation、同键不同请求 409；合法 queued→dispatched→acknowledged→running→succeeded；非法状态跃迁拒绝；重复结果幂等、冲突结果拒绝；断线进入 recovery_pending；过期租约在恢复时进入 reconciling；无对账器时保持非终态并返回明确错误。

- [ ] **Step 2: 运行测试确认失败**

Run: `npm --prefix server test -- --runInBand src/tests/reliability-operations.test.ts`  
Expected: FAIL，因为 Orchestrator 不存在。

- [ ] **Step 3: 实现状态机**

所有状态转换经 Store.update 完成；派发前持久化随机 commandId、attempt 和 lease。Dispatcher/Reconciler 按 Operation.type 注册，不引用 Express/ws。complete/fail 校验 commandId、attempt、requestHash 和当前租约。启动恢复只处理非终态 Operation，不虚构外部结果。

- [ ] **Step 4: 运行状态机测试和完整 Jest**

Run: `npm --prefix server test -- --runInBand src/tests/reliability-operations.test.ts`  
Expected: 全部 PASS；再运行完整 Jest 确认无回归。

### Task 4: Agent Gateway、显式路由和镜像推送接入

**Files:**
- Create: `server/src/services/agentGateway.ts`
- Modify: `server/src/index.ts`
- Modify: `server/src/services/imagePush.ts`
- Modify: `server/src/routes/images.ts`
- Test: `server/src/tests/security-websocket.test.ts`
- Test: `server/src/tests/reliability-agent-gateway.test.ts`

**Interfaces:**
- Consumes: Task 2 认证/能力、Task 3 派发/ACK/结果/恢复。
- Produces: `teamwork.agent.v1` 消息 `operation_assigned`、`operation_ack`、`operation_progress`、`operation_result`；`workstation-agent` 推送请求必须包含 `environmentId`，现有 `docker-cli` 继续使用 `executionTarget=server`。

- [ ] **Step 1: 写失败协议测试**

使用本机临时端口启动三个 Agent，验证同用户仍按 environmentId 路由；缺能力、跨项目、错误连接和过期 Token 被拒绝；重复 ACK/结果无副作用；断线不直接 failed；后端重启后原 Agent 重连并恢复任务。现有无版本 Agent 测试改为 v1。

- [ ] **Step 2: 运行协议测试确认失败**

Run: `npm --prefix server test -- --runInBand src/tests/reliability-agent-gateway.test.ts src/tests/security-websocket.test.ts`  
Expected: FAIL，因为新 Gateway 和显式路由不存在。

- [ ] **Step 3: 提取 Gateway 并接入镜像推送**

将 Agent 认证、任务消息和连接清理移出 `index.ts`，保留用户广播。Gateway 只传输并调用 Orchestrator。ImagePushService 的公开 ImagePushTask 形状保持兼容，但执行状态映射到持久化 Operation；Harbor digest 对账成功后才创建镜像记录。取消按用户选择第一台在线 Agent 的逻辑。

- [ ] **Step 4: 运行 WebSocket、推送和完整服务端回归**

Run: `npm --prefix server test -- --runInBand src/tests/reliability-agent-gateway.test.ts src/tests/security-websocket.test.ts src/tests/security-harbor.test.ts`  
Expected: 全部 PASS；完整 Jest 随后通过。

### Task 5: 工作站 Agent v1 与只读 Docker 盘点

**Files:**
- Modify: `tools/workstation-agent.mjs`
- Create: `tools/agent-protocol.mjs`
- Create: `server/src/tests/reliability-workstation-agent.test.ts`

**Interfaces:**
- Consumes: Task 4 的 v1 消息。
- Produces: 客户端 `operation_ack/progress/result`、最终结果缓存、重复分配去重、`docker.inventory` 只读结果；支持 `codex`、`zcode`、`kimi-code`。

- [ ] **Step 1: 写失败客户端测试**

以 fake WebSocket 和假 Docker 执行器验证 ACK/进度/结果、断线缓存重发、重复任务不重复执行、忙碌拒绝；auto 模式在限定故障窗口后可回退 HTTP。盘点使用 `docker ps/inspect` 和 `docker compose ls/config` 的结构化输出，环境变量只返回键名，挂载值不含秘密内容。

- [ ] **Step 2: 运行测试确认失败**

Run: `npm --prefix server test -- --runInBand src/tests/reliability-workstation-agent.test.ts`  
Expected: FAIL，因为 v1 客户端和盘点能力不存在。

- [ ] **Step 3: 实现客户端协议和盘点**

共享协议解析放入 `agent-protocol.mjs`；执行器保持白名单，不增加 shell 工具。实际推送沿用本机 Docker 登录会话，不接收全局 Harbor 密码。进程收到终止信号时先停止接收新任务，再安全退出。

- [ ] **Step 4: 运行客户端与 Gateway 测试**

Run: `npm --prefix server test -- --runInBand src/tests/reliability-workstation-agent.test.ts src/tests/reliability-agent-gateway.test.ts`  
Expected: 全部 PASS。

### Task 6: MigrationRun、盘点计划与迁移 API

**Files:**
- Create: `server/src/services/migrations/types.ts`
- Create: `server/src/services/migrations/plan.ts`
- Create: `server/src/services/migrations/service.ts`
- Create: `server/src/routes/migrations.ts`
- Modify: `server/src/index.ts`
- Test: `server/src/tests/migration-service.test.ts`

**Interfaces:**
- Consumes: Task 1 MigrationRun、Task 3 Operation、Task 5 盘点结果。
- Produces: `createMigration`、`getMigration`、`confirmMigrationPlan`、`retryMigration`、`cancelMigration`；API `/api/migrations`、`/api/migrations/:id`、`/api/migrations/:id/plan/confirm`、`/retry`、`/cancel`。

- [ ] **Step 1: 写失败服务/API 测试**

验证盘点→draft→confirm→ready；未确认计划不能写入；非法阶段重试/取消被拒绝；viewer、非项目成员和非环境 owner 被拒绝；计划只包含支持的资源和 Secret 引用；同客户端幂等创建返回同一 MigrationRun；秘密值不进入运行单。

- [ ] **Step 2: 运行测试确认失败**

Run: `npm --prefix server test -- --runInBand src/tests/migration-service.test.ts`  
Expected: FAIL，因为迁移服务和路由不存在。

- [ ] **Step 3: 实现迁移模型、计划和路由**

计划只覆盖规格支持的 Kubernetes kind 和明确端口/依赖/卷映射；不支持的 Compose 字段形成阻断风险。计划确认使用当前用户重新授权。Service 通过 Operation Orchestrator 创建盘点、推送、apply 和 verify 操作，不直接调用 WebSocket。

- [ ] **Step 4: 运行迁移测试和完整 Jest**

Run: `npm --prefix server test -- --runInBand src/tests/migration-service.test.ts`  
Expected: 全部 PASS；完整 Jest 随后通过。

### Task 7: 资源所有权、阶段恢复和真实验证门禁

**Files:**
- Create: `server/src/services/migrations/kubernetes.ts`
- Create: `server/src/services/migrations/verification.ts`
- Modify: `server/src/services/k8s/policy.ts`
- Modify: `server/src/services/k8s/manifests.ts`
- Modify: `server/src/routes/deployments/manifests.ts`
- Test: `server/src/tests/migration-kubernetes.test.ts`
- Test: `server/src/tests/migration-verification.test.ts`

**Interfaces:**
- Consumes: Task 6 MigrationRun/Operation、现有 K8s facade 和 Harbor digest 查询。
- Produces: 带所有权的分阶段 apply、资源级结果、MigrationRun 对账和 `verifyMigration(run)`。

- [ ] **Step 1: 写失败测试**

覆盖所有迁移资源带 project/migration/managed 标记；依赖失败后不写后续资源；重试保留同名资源并跳过已对账项；无匹配所有权时禁止清理。验证要求 Deployment ready、Service Endpoint、PVC Bound、Job Complete；HTTP/TCP 只接受目标 namespace 的 Service/Ingress 派生目标，拒绝任意 URL/IP；任一业务断言失败时不能进入 awaiting_cutover。

- [ ] **Step 2: 运行测试确认失败**

Run: `npm --prefix server test -- --runInBand src/tests/migration-kubernetes.test.ts src/tests/migration-verification.test.ts`  
Expected: FAIL，因为所有权、恢复和业务门禁不存在。

- [ ] **Step 3: 实现迁移专用 K8s 路径和验证**

保留普通清单导入兼容入口；迁移路径使用所有权上下文和逐资源结果。Kubernetes 外部写入与 Operation 状态不作为伪事务处理。验证器通过 K8s API 解析允许目标，再执行有超时和响应大小限制的探测。迁移完成后只进入 awaiting_cutover，不停止 Docker 源应用。

- [ ] **Step 4: 运行迁移、K8s 安全和完整测试**

Run: `npm --prefix server test -- --runInBand src/tests/migration-kubernetes.test.ts src/tests/migration-verification.test.ts src/tests/security-k8s-policy.test.ts`  
Expected: 全部 PASS；完整 Jest 随后通过。

### Task 8: Codex/ZCode/Kimi Code 的 MCP 与 CLI 适配器

**Files:**
- Create: `tools/agent-contracts.mjs`
- Create: `tools/agent-adapter.mjs`
- Create: `tools/mcp-server.mjs`
- Modify: `package.json`
- Modify: `package-lock.json`
- Test: `server/src/tests/agent-adapters.test.ts`

**Interfaces:**
- Consumes: Task 4/6/7 的 HTTP API 和 Operation/MigrationRun 查询。
- Produces: 规格中的八个工具、统一 JSON Schema、结构化错误和异步任务轮询；`agent-adapter.mjs --client codex|zcode|kimi-code`。

- [ ] **Step 1: 写失败适配器测试**

启动临时 mock HTTP API，验证八工具名称/Schema、认证头、Idempotency-Key、错误映射、敏感字段脱敏和轮询退出；MCP 完成 initialize、tools/list、tools/call；三个客户端标识获得相同业务结果。任意 shell、秘密读取和自审批工具不存在。

- [ ] **Step 2: 运行测试确认失败**

Run: `npm --prefix server test -- --runInBand src/tests/agent-adapters.test.ts`  
Expected: FAIL，因为适配器不存在。

- [ ] **Step 3: 实现共享 contracts、CLI 和 MCP Server**

CLI 使用 Node 内置 fetch；MCP 固定使用 `@modelcontextprotocol/sdk@1.32.2`（Node `>=18`），并通过正常 npm 依赖解析更新锁文件。适配器不复制授权逻辑，所有操作调用服务端。长任务返回 Operation ID 或有限间隔轮询，不永久占用模型连接。

- [ ] **Step 4: 运行适配器测试和构建**

Run: `npm --prefix server test -- --runInBand src/tests/agent-adapters.test.ts`  
Expected: 全部 PASS；`npm run build` 和 `npm --prefix server run build` 通过。

### Task 9: 迁移运行单和 Agent 状态前端

**Files:**
- Create: `src/components/deployment/MigrationCenter.tsx`
- Modify: `src/components/deployment/DeploymentManager.tsx`
- Modify: `src/components/environment/DevEnvironment.tsx`
- Modify: `src/lib/api.ts`
- Modify: `src/types/index.ts`
- Test: `tests/migration.spec.ts`

**Interfaces:**
- Consumes: Task 6/7 API 和 Task 2 环境状态。
- Produces: 迁移盘点、计划确认、运行单时间线、重试/取消、验证结果和人工切换说明；显式 environmentId 选择。

- [ ] **Step 1: 写失败 Playwright 测试**

覆盖只读盘点、风险确认、部分失败状态、恢复中对账、验证失败禁止切换、成功后 awaiting_cutover；环境列表显示 codex/zcode/kimi-code 和能力，推送必须选择指定环境；页面和 localStorage 不含 Token/秘密值。

- [ ] **Step 2: 运行测试确认失败**

Run: `STORE_PERSISTENCE=false npx playwright test tests/migration.spec.ts`  
Expected: FAIL，因为迁移视图和状态字段不存在。缺少默认浏览器时使用项目支持的 `PLAYWRIGHT_CHROME_EXECUTABLE_PATH`，不修改断言绕过失败。

- [ ] **Step 3: 实现 API 类型和迁移视图**

MigrationCenter 作为应用部署内的独立组件，不继续扩张 DeploymentManager 的单文件职责。所有操作使用显式项目/环境和幂等键；阶段状态与规格一致，禁止前端自行推断成功。环境页不展示已有长期 Token。

- [ ] **Step 4: 运行 Playwright 与前端构建**

Run: `STORE_PERSISTENCE=false npx playwright test`  
Expected: 全部 PASS，包括新增用例和既有用例；`npm run build` 通过。

### Task 10: 故障验收、真实试点与文档

**Files:**
- Create: `tools/reliability-acceptance.mjs`
- Create: `tools/migration-real-pilot.mjs`
- Modify: `README.md`
- Modify: `docs/平台操作手册.md`
- Modify: `docs/后续开发计划-2026-11-24.md`
- Test: 使用现有 Jest/Playwright 和新增故障验收脚本。

**Interfaces:**
- Consumes: 前九个任务的公开 API、Agent 协议和真实环境工具。
- Produces: 可重复运行的故障验收与示例迁移报告。

- [ ] **Step 1: 增加故障验收断言**

脚本覆盖后端重启恢复、执行中断线、三 Agent 路由、重复回执、部分失败恢复、PVC/Job/业务验证阻断和秘密泄露扫描。所有测试使用独立存储、虚构凭据和本轮命名资源；失败也执行清理。

- [ ] **Step 2: 先运行故障验收并记录真实失败**

Run: `node tools/reliability-acceptance.mjs`  
Expected: 新能力尚未全部接线时应明确失败；不得把失败写成 warning 后通过。

- [ ] **Step 3: 完成接线、文档和真实试点**

文档说明 v1 协议、凭据一次展示、MCP/CLI 用法、迁移审批、人工切换、恢复和限制。真实试点仅在用户授权的真实 Harbor/kind 环境执行，先无状态示例，再测试数据库；旧 Docker 应用和源数据保持不变。

- [ ] **Step 4: 执行最终完整验证**

Run: `npm --prefix server test -- --runInBand`  
Run: `STORE_PERSISTENCE=false npx playwright test`  
Run: `npm run build && npm --prefix server run build`  
Run: 本地 mock 工作流、`npm run acceptance:real-ready`、故障验收和真实试点。  
Expected: 全部退出码 0；只有明确列为可选的环境能力才允许 skipped。检查 git status，删除不需要的临时脚本和测试产物，保留用户已有改动。

## Plan Self-Review Notes

- 规格中的 Agent、Operation、MigrationRun、协议、恢复、所有权、验证、安全、适配器、前端和测试分别由 Tasks 1–10 覆盖。
- 所有跨任务类型以 Task 1 为源；Orchestrator 接口由 Task 3 定义，Gateway/迁移/镜像推送只消费该接口。
- 普通清单导入保持兼容，迁移专用路径增加所有权与恢复，避免把现有用户资源误纳入自动清理。
- 单实例下使用 SQLite 文档更新和租约；未来多实例只需替换 Operation Store 与调度基础设施，不改变 Agent 工具语义。
- 不自动提交代码；实施完成后由用户决定提交、推送或继续审查。
