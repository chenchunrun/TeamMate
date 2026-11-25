# TeamWork 安全修复实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 修复安全审计报告中的 17 项问题，升级受影响依赖，并用安全负向测试和全量回归证明攻击路径已关闭。

**Architecture:** 以集中式 `accessControl` 服务统一项目、角色和资源 owner 授权，以持久化 `sessionVersion` 撤销会话；Kubernetes 清单在独立策略层完成全量预检，WebSocket 使用显式受众和连接级 Agent 绑定。前后端共享显式项目模型，真实推送结果由 Harbor artifact/digest 复核。

**Tech Stack:** TypeScript、React 19、Express、Jest/Supertest、ws、better-sqlite3、Kubernetes client-node、Zod、Playwright、npm。

**Spec:** `docs/superpowers/specs/2026-11-24-security-remediation-design.md`

## Global Constraints

- 安全优先、默认拒绝、失败关闭；不使用 `npm audit fix --force`。
- access token 15 分钟；refresh token 默认 30 天；令牌必须包含 `type`、`sessionVersion`、issuer、audience，验证限定 HS256。
- admin 管理全部资源；developer 仅限所属项目或自己的环境；viewer 仅读所属项目且不能写环境。
- 无法唯一映射的旧资源仅 admin 可见和管理。
- WebSocket `maxPayload` 为 64 KiB；Agent 不能订阅用户频道；回执必须来自原始任务连接。
- 生产环境禁止演示用户、Harbor fail-open、明文 Harbor URL 和非 HTTPS `PUBLIC_BASE_URL`。
- 新部署和清单导入必须携带有效 `projectId`；任何清单文档不安全时不得产生部分写入。
- 改密后包括当前会话在内的全部会话失效。
- 动态测试只使用内存 store、本机临时端口和虚构凭据，不连接真实基础设施。
- 不自动执行 Git commit、push 或 reset；保留用户已有及并行修改。

## Review Focus

- 旧持久化用户/项目/部署缺少新字段：加载时应补默认值，未映射资源不得对非 admin 泄露；由 Task 2、3 的迁移测试覆盖。
- 同一 YAML 包含合法与恶意文档、空 namespace 或深嵌套结构：必须全部预检且集群 stub 零调用；由 Task 6 测试覆盖。
- Agent 断线重连、重复回执和错误连接回执：只有原连接的首次有效回执能结算任务；由 Task 7 测试覆盖。
- 用户已订阅后发生降权或项目移除：下一条广播必须被抑制；由 Task 7 测试覆盖。
- Kubernetes/Nodemailer 主版本升级导致响应结构和类型变化：构建、现有 API 测试和邀请/部署 mock 流程必须验证实际调用，而非只安装成功；由 Task 1、11 覆盖。

---

### Task 1: 升级依赖并完成主版本兼容迁移

**Files:**
- Modify: `package.json`、`package-lock.json`
- Modify: `server/package.json`、`server/package-lock.json`
- Modify as required by compiler: `server/src/services/k8s/*.ts`、`server/src/services/inviteMailer.ts`
- Test: `server/src/tests/api.test.ts`

**Interfaces:**
- Produces: 修复后的依赖锁文件；现有服务公开签名保持不变。
- Preserves: Jest、Playwright、Express 路由和 K8s service 对现有调用方的接口。

- [ ] **Step 1: 建立升级前基线**

Run: `npm run build && npm --prefix server run build && npm --prefix server test -- --runInBand`  
Expected: 构建和现有测试通过；若存在与本次无关的基线失败，记录后再继续，不归因于升级。

- [ ] **Step 2: 升级直接依赖到安全修复线**

根目录至少覆盖 `zod@4.6.6`、Vite 7.x 最新修复版、PostCSS 8.x 最新修复版；server 至少覆盖 `@kubernetes/client-node@2.0.2`、`axios@1.20.0`、`ws@8.21.0`、`yaml@2.8.3`、`compression@1.8.2`、`morgan@1.12.1`、`nodemailer@10.6.1`、`uuid@11.1.1`。Express 选择最新兼容 4.x，使 body-parser 进入修复版本；同步更新类型包和传递依赖。

- [ ] **Step 3: 根据 TypeScript 错误适配主版本 API**

逐个处理 Kubernetes client 响应对象和 Nodemailer 类型变化；不得用 `any` 或跳过编译掩盖变化，不全局机械删除 `.body`，以安装版本的实际类型为准。

- [ ] **Step 4: 验证升级**

Run: `npm run build && npm --prefix server run build && npm --prefix server test -- --runInBand`  
Expected: 全部通过。

Run: `npm audit --registry=https://registry.npmjs.org && npm --prefix server audit --registry=https://registry.npmjs.org`  
Expected: 无剩余公告；若上游无兼容修复，停止并报告具体组件，不强制升级。

### Task 2: 会话版本、令牌隔离和统一密码策略

**Files:**
- Create: `server/src/services/passwordPolicy.ts`
- Create: `server/src/tests/security-auth.test.ts`
- Modify: `server/src/types/index.ts`
- Modify: `server/src/services/store.ts`
- Modify: `server/src/middleware/auth.ts`
- Modify: `server/src/routes/auth.ts`
- Modify: `server/src/routes/users.ts`
- Modify: `server/src/routes/permissions.ts`
- Modify: `src/components/auth/LoginScreen.tsx`

**Interfaces:**
- Produces: `passwordSchema: z.ZodString`、`PASSWORD_POLICY_MESSAGE: string`。
- Produces: `User.sessionVersion: number`；旧用户加载默认 0，新用户默认 0。
- Produces: `TokenClaims = { id: string; type: 'access' | 'refresh'; sessionVersion: number; jti?: string }`。
- Produces: `revokeUserSessions(userId: string): void`；认证中间件每次从 store 构造当前 `AuthUser`。

- [ ] **Step 1: 写失败认证测试**

在 `security-auth.test.ts` 覆盖：refresh token 作为 Bearer 返回 401；降权、删除、改密后旧 access token 返回 401；旧 refresh token 不能刷新；6 位密码和 `change-me` 被拒绝；合法 12 位复杂密码可注册；改密后当前 Cookie 也失效。

- [ ] **Step 2: 运行并确认失败**

Run: `npm --prefix server test -- --runInBand src/tests/security-auth.test.ts`  
Expected: 因旧会话仍被接受或弱密码通过而 FAIL。

- [ ] **Step 3: 实现会话版本与密码策略**

JWT 签发统一加入类型、版本、issuer/audience；access 验证拒绝 refresh；refresh store 以 jti 跟踪并按用户撤销。角色/密码变化递增 `sessionVersion`，用户不存在直接 401。所有密码入口复用 `passwordSchema`，生产 bootstrap 同样执行策略。

- [ ] **Step 4: 验证认证修复**

Run: `npm --prefix server test -- --runInBand src/tests/security-auth.test.ts src/tests/api.test.ts`  
Expected: PASS；现有 refresh 轮换和登录流程保持正常。

### Task 3: 项目模型、旧数据迁移和集中授权服务

**Files:**
- Create: `server/src/services/accessControl.ts`
- Create: `server/src/tests/security-access.test.ts`
- Modify: `server/src/types/index.ts`、`src/types/index.ts`
- Modify: `server/src/services/store.ts`

**Interfaces:**
- Produces: `TeamProject.namespaces: string[]`、`Deployment.projectId?: string`、通知可选 `projectId/userId`。
- Produces: `getVisibleProjects(user: AuthUser): TeamProject[]`。
- Produces: `canAccessProject(user: AuthUser, projectId: string, action: 'read' | 'write'): boolean`。
- Produces: `resolveDeploymentProject(deployment: Deployment): TeamProject | undefined`。
- Produces: `resolveImageProject(image: Image, harborProjects: HarborProject[]): TeamProject | undefined`。
- Produces: `canAccessEnvironment(user: AuthUser, environment: DevEnvironment, action: 'read' | 'write'): boolean`。

- [ ] **Step 1: 写失败授权单元测试**

覆盖 admin 全项目、developer/viewer 仅成员项目、namespace 白名单、Harbor ID/名称解析、环境 owner，以及缺少 `namespaces/projectId/sessionVersion` 的旧快照迁移。无法唯一映射的部署必须返回 undefined。

- [ ] **Step 2: 运行并确认失败**

Run: `npm --prefix server test -- --runInBand src/tests/security-access.test.ts`  
Expected: 因服务或字段不存在而 FAIL。

- [ ] **Step 3: 实现模型与纯授权服务**

为项目增加 namespace 白名单，为工作负载增加项目映射；按 spec 的 projectId→annotation→唯一 namespace→唯一 Harbor 项目顺序解析。store 返回副本，迁移不删除旧数据。

- [ ] **Step 4: 验证授权服务**

Run: `npm --prefix server test -- --runInBand src/tests/security-access.test.ts`  
Expected: PASS。

### Task 4: 将项目、环境、镜像和审计路由接入统一授权

**Files:**
- Modify: `server/src/routes/permissions.ts`
- Modify: `server/src/routes/environments.ts`
- Modify: `server/src/routes/images.ts`
- Modify: `server/src/routes/harbor.ts`
- Modify: `server/src/routes/deployments/crud.ts`
- Modify: `server/src/routes/deployments/governance.ts`
- Modify: `server/src/routes/deployments/audit.ts`
- Modify: `server/src/routes/monitor.ts`
- Modify: `server/src/services/environmentBinding.ts`
- Test: `server/src/tests/security-access.test.ts`、`server/src/tests/api.test.ts`

**Interfaces:**
- Consumes: Task 3 的全部授权与资源解析函数。
- Produces: 创建部署/清单之外的部署路由只接受已映射且当前用户可访问的资源；环境 diagnostics 响应不包含 token 或认证命令。
- Removes: 公共 `POST /api/monitor/activities`；业务日志继续由服务端内部写入。前端方法由 Task 8 删除。

- [ ] **Step 1: 写失败 HTTP 授权测试**

覆盖非成员项目列表不可见、详情/写操作 403；viewer 审计导出/告警/通知清理 403；viewer 读取他人环境 403；其他 developer 更新环境 403；diagnostics 不含 token；admin 对未映射资源仍可访问；用户/邀请响应不含 password。

- [ ] **Step 2: 运行并确认失败**

Run: `npm --prefix server test -- --runInBand src/tests/security-access.test.ts`  
Expected: 至少复现审计和环境的旧 200/201 响应。

- [ ] **Step 3: 接入路由授权并收紧响应**

所有列表先过滤再返回；详情和写操作重新解析目标资源。项目/成员管理仍 admin-only；集群级诊断保持 admin/developer；环境 heartbeat-guide 仅 owner/admin，diagnostics 返回不含秘密的状态和脱敏建议。权限 API 统一使用脱敏用户 DTO。

- [ ] **Step 4: 验证路由与现有功能**

Run: `npm --prefix server test -- --runInBand src/tests/security-access.test.ts src/tests/api.test.ts`  
Expected: PASS；为合法现有测试补充项目成员/owner 前置条件，而不是删除负向断言。

### Task 5: Kubernetes 清单全量预检和项目绑定

**Files:**
- Create: `server/src/services/k8s/policy.ts`
- Create: `server/src/tests/security-k8s-policy.test.ts`
- Modify: `server/src/services/k8s/manifests.ts`
- Modify: `server/src/services/k8s/create.ts`
- Modify: `server/src/services/k8s/workloads.ts`
- Modify: `server/src/routes/deployments/manifests.ts`
- Modify: `server/src/routes/deployments/crud.ts`

**Interfaces:**
- Produces: `validateManifestDocuments(documents: unknown[], project: TeamProject, user: AuthUser): ManifestPolicyResult`。
- Produces: `ManifestPolicyResult = { valid: boolean; errors: Array<{ index: number; kind: string; namespace: string; name: string; reason: string }> }`。
- Changes: manifest validate/import API 请求为 `{ manifest: string; projectId: string }`。
- Changes: `createDeployment` 配置必须包含 `projectId`，工作负载 annotation 写入 `teamwork/project-id`。

- [ ] **Step 1: 写失败策略与零副作用测试**

测试 privileged、allowPrivilegeEscalation、hostPID/IPC/Network、hostPath、危险 capabilities、未授权 ServiceAccount、系统/非项目 namespace、LoadBalancer/NodePort、开放 Ingress annotation、默认密码和合法+恶意混合文档。断言 `valid=false`，真实 API stub 调用次数为 0；合法 ClusterIP/办公网 Ingress 被规范化。

- [ ] **Step 2: 运行并确认失败**

Run: `npm --prefix server test -- --runInBand src/tests/security-k8s-policy.test.ts`  
Expected: 现有校验器接受危险文档而 FAIL。

- [ ] **Step 3: 实现共享策略和规范化**

validate 与 apply 共用同一策略；apply 在 mock/real 分支之前完成所有文档预检。Ingress 强制覆盖 class/CIDR，Service 强制 ClusterIP，敏感 env 必须引用 Secret。真实读取优先还原项目 annotation，旧资源按 Task 3 解析。

- [ ] **Step 4: 验证策略与现有部署**

Run: `npm --prefix server test -- --runInBand src/tests/security-k8s-policy.test.ts src/tests/api.test.ts`  
Expected: PASS。

### Task 6: WebSocket 资源限制、受众隔离和 Agent 回执绑定

**Files:**
- Create: `server/src/tests/security-websocket.test.ts`
- Modify: `server/src/index.ts`
- Modify: `server/src/services/imagePush.ts`
- Modify: `server/src/services/store.ts`
- Modify: `server/src/types/index.ts`
- Modify: `src/hooks/useRealtimeChannel.ts`

**Interfaces:**
- Produces: `BroadcastAudience = { projectId?: string; userId?: string; adminOnly?: boolean }`。
- Changes: `broadcast(channel: string, data: unknown, audience: BroadcastAudience = { adminOnly: true }): void`。
- Produces: pending Agent 任务保存 `agentClient`、`environmentId`、`userId` 和 32 字节随机回执 ID。
- Consumes: Task 3 的项目授权和 Task 2 的当前用户会话验证。

- [ ] **Step 1: 写失败 WebSocket 测试**

使用临时端口覆盖：未认证/错误连接回执不结算任务；重复回执无效；原连接首次回执有效；断线后旧连接回执无效；Agent 订阅被拒绝；viewer 收不到无权限项目广播；无 audience 仅 admin；项目移除或降权后的下一条广播被抑制；超过 64 KiB 的消息被关闭。

- [ ] **Step 2: 运行并确认失败**

Run: `npm --prefix server test -- --runInBand src/tests/security-websocket.test.ts`  
Expected: 至少复现未认证伪造成功和跨用户广播。

- [ ] **Step 3: 实现连接与广播安全**

配置连接/消息限制和认证超时；Origin 复用 CORS 白名单；每次广播重新验证用户及项目。所有 broadcast 调用方提供项目或用户受众；通知模型携带受众，Agent 仅接收直接任务。回执校验原始 WS 对象、agentSession、环境、用户和随机 ID。

- [ ] **Step 4: 验证 WebSocket 与现有任务流**

Run: `npm --prefix server test -- --runInBand src/tests/security-websocket.test.ts src/tests/api.test.ts`  
Expected: PASS，且测试不执行 Docker。

### Task 7: Harbor 失败关闭、传输安全和推送结果核验

**Files:**
- Create: `server/src/services/securityConfig.ts`
- Modify: `server/src/services/harbor.ts`
- Modify: `server/src/services/imagePush.ts`
- Modify: `server/src/services/environmentBinding.ts`
- Modify: `server/src/routes/permissions.ts`
- Modify: `tools/workstation-agent.mjs`
- Modify: `.env.example`、`server/.env.example`
- Test: `server/src/tests/security-harbor.test.ts`、`server/src/tests/security-websocket.test.ts`

**Interfaces:**
- Produces: `validateSecurityConfiguration(env: NodeJS.ProcessEnv): void`，在服务初始化时执行。
- Produces: `PUBLIC_BASE_URL`；生产必须 HTTPS，Agent URL 从它派生，不使用 Host。
- Produces: `harborService.verifyPushedImage(targetImage: string): Promise<{ digest: string; size: number }>`。
- Produces: 可重试的 Harbor 权限同步失败记录；权限路由返回 502，不报告成功。
- Removes: Agent 任务中的 `harborUsername/harborPassword`；Agent 使用本地 Docker 登录会话。

- [ ] **Step 1: 写失败配置和 Harbor 测试**

覆盖生产 fail-open/明文 URL 启动拒绝；Harbor 成员更新或移除失败返回 502；真实推送只有在 artifact/digest 查询成功后才创建镜像记录；Agent 任务不包含凭据；PUBLIC_BASE_URL 不受 Host 影响。

- [ ] **Step 2: 运行并确认失败**

Run: `npm --prefix server test -- --runInBand src/tests/security-harbor.test.ts`  
Expected: 因默认 fail-open 或凭据下发而 FAIL。

- [ ] **Step 3: 实现失败关闭与结果核验**

权限同步异常使用显式上游错误；记录可重试待对账操作。真实 docker/workstation 推送后调用 Harbor 查询并保存实际 digest/size；mock 使用明确 mock digest。生产校验 HTTPS/WSS 和 Harbor fail-open，开发保持显式 mock 可用。

- [ ] **Step 4: 验证 Harbor 与 Agent 流程**

Run: `npm --prefix server test -- --runInBand src/tests/security-harbor.test.ts src/tests/security-websocket.test.ts src/tests/api.test.ts`  
Expected: PASS。

### Task 8: 前端项目选择、敏感草稿和数据库密码修复

**Files:**
- Modify: `src/lib/api.ts`
- Modify: `src/components/deployment/DeploymentManager.tsx`
- Modify: `src/components/permission/PermissionManager.tsx`
- Modify: `src/components/environment/DevEnvironment.tsx`
- Modify: `src/components/image/ImageManager.tsx`
- Modify: `src/hooks/useStore.ts`
- Modify: `src/App.tsx`
- Modify: `tests/e2e.spec.ts`

**Interfaces:**
- Consumes: Task 4/5 的项目过滤、`projectId` 请求字段和脱敏 diagnostics。
- Produces: 部署创建和清单导入必须选择项目；namespace 仅从所选项目白名单选择。
- Produces: 安全的非敏感草稿 DTO，不包含 dependencyPassword、manifestTemplatePassword 或其他秘密。
- Removes: `change-me`、空 Redis 密码和前端通用 `api.createActivity` 调用。

- [ ] **Step 1: 写失败的前端行为回归**

扩展现有 Playwright：选择项目后仅显示允许 namespace；不选项目不能创建/导入；弱/默认数据库密码不能生成或提交；敏感字段不会出现在 localStorage；改密后回登录页；viewer 看不到无权限资源和操作。

- [ ] **Step 2: 运行相关用例并确认失败**

Run: `npx playwright test`  
Expected: 新安全行为断言 FAIL；使用现有本地测试栈，不连接真实 provider。

- [ ] **Step 3: 实现前后端项目适配和敏感字段清理**

项目创建/管理增加 namespace 白名单；部署、清单、镜像只提交当前可访问项目。草稿使用显式非敏感 DTO，退出登录删除历史敏感 key；所有数据库模板要求非空强密码。diagnostics UI 不再读取 token。

- [ ] **Step 4: 验证前端**

Run: `npm run build && npx playwright test`  
Expected: 构建和 Playwright 通过。

### Task 9: readiness、CSV、演示保护和剩余服务端收口

**Files:**
- Create: `server/src/services/csv.ts`
- Create: `server/src/services/readinessCache.ts`
- Create: `server/src/tests/security-misc.test.ts`
- Modify: `server/src/index.ts`
- Modify: `server/src/services/deploymentGovernance.ts`
- Modify: `server/src/services/deploymentAuditExport.ts`
- Modify: `server/src/services/monitor.ts`
- Modify: `server/src/services/store.ts`

**Interfaces:**
- Produces: `toSafeCsv(headers: Array<string | number>, rows: Array<Array<string | number>>): string`。
- Produces: `readinessCache.getOrRefresh<T>(key: string, ttlMs: number, loader: () => Promise<T>): Promise<T>`，同一 key 并发只执行一个 loader。
- Consumes: Task 7 的生产配置校验，store demo 初始化使用相同约束。

- [ ] **Step 1: 写失败工具测试**

覆盖 `= + - @` 及前导空白公式中和、普通 CSV 引号/逗号/换行保持；readiness 连续和并发调用不重复 spawn；生产 demo 被拒绝、测试 demo 可用。

- [ ] **Step 2: 运行并确认失败**

Run: `npm --prefix server test -- --runInBand src/tests/security-misc.test.ts`  
Expected: 因公式未中和或重复 loader 调用而 FAIL。

- [ ] **Step 3: 实现共享工具**

所有 CSV 导出改用 `toSafeCsv`；`/ready` 只读缓存，单飞后台刷新，昂贵自检不随请求执行；demo 生产保护接入启动路径。

- [ ] **Step 4: 验证工具与服务端全量测试**

Run: `npm --prefix server test -- --runInBand && npm --prefix server run build`  
Expected: 全部通过。

### Task 10: 文档、完整回归与攻击场景复验

**Files:**
- Modify: `README.md`
- Modify: `docs/平台操作手册.md`
- Modify: `.env.example`、`server/.env.example`
- Modify: `docs/代码安全审计报告-2026-11-24.md`（增加修复验证附录，不删除原始发现）
- Test: 全部既有测试和新增安全测试

**Interfaces:**
- Consumes: 前 9 项任务的最终配置和行为。
- Produces: 可执行的生产配置说明、旧资源映射说明、重新登录说明和修复验证记录。

- [ ] **Step 1: 更新操作与配置文档**

明确 `PUBLIC_BASE_URL`、HTTPS、sessionVersion 上线后重新登录、项目 namespace 白名单、Harbor fail-closed、Agent 本地 Docker 登录和未映射旧资源的 admin 处理流程。

- [ ] **Step 2: 运行标准构建与测试**

Run: `npm run build && npm --prefix server run build && npm --prefix server test -- --runInBand && npx playwright test`  
Expected: 全部通过。

- [ ] **Step 3: 运行本地 mock 工作流**

Run: `npm run workflow-smoke:local`  
Expected: 退出码 0，不操作真实 Harbor/Kubernetes/Docker；若流程要求真实资源则改用现有纯 mock 测试入口并明确记录。

- [ ] **Step 4: 复验扫描和原始攻击路径**

Run: 根目录/server `npm audit --registry=https://registry.npmjs.org`，Semgrep 与变更文件 ESLint。重新执行审计中的隔离 Supertest、WebSocket 和恶意清单场景。  
Expected: 原越权 200/201 变为 401/403，伪造 Agent 回执不结算，危险清单零集群调用，无未处理依赖公告。

- [ ] **Step 5: 检查最终工作区**

Run: `git status --short`  
Expected: 只包含本次安全修复、测试、文档以及用户已有/并行改动；不删除用户文件，不自动提交。
