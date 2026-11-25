# TeamWork 安全修复设计

**日期**：2026-11-24  
**依据**：`docs/代码安全审计报告-2026-11-24.md`  
**目标提交基线**：`d038925e3a8bf374b959c95c51458d6aaa0916ca` 及后续 UI 修正  
**策略**：安全优先、默认拒绝、失败关闭、前后端同步适配

## 1. 目标与成功标准

修复审计报告中的 17 项第一方代码/配置问题，并升级存在公告的前后端依赖。成功标准如下：

- 已删除、降权、改密用户的旧会话不能继续调用 API。
- viewer、非项目成员、非环境 owner、未认证 WebSocket 的越权请求得到明确 401/403。
- 特权或跨项目 Kubernetes 清单在调用集群前被拒绝；办公网网络策略不可由输入覆盖。
- Agent 回执只能由接收该任务的原始已认证连接提交，推送结果以 registry 实际 artifact/digest 为准。
- Harbor 权限同步失败不再返回平台成功。
- 敏感密码不进入 localStorage、普通部署响应或日志，不存在默认数据库密码。
- 新增负向安全测试，并保持现有功能测试、前后端构建和 mock 工作流通过。
- 根目录与 `server/` 的 npm audit 在实施时不存在已知未处理公告；若上游无可用修复，停止并明确报告，而不使用强制升级掩盖兼容性问题。

## 2. 范围与非目标

### 范围内

- Express 认证、会话、项目/环境/审计授权。
- WebSocket 用户订阅、Agent 认证、任务派发与回执。
- Kubernetes 清单校验、规范化、项目 namespace 映射。
- Harbor 权限同步与镜像推送结果核验。
- React 项目选择、密码策略、敏感草稿和数据库模板。
- 依赖升级、锁文件、示例环境变量和相关文档。
- 安全回归测试与现有测试适配。

### 非目标

- 不重新设计 UI 视觉样式或引入新的前端框架。
- 不引入外部网关、OPA 服务或新的数据库。
- 不对真实生产数据执行迁移演练，不连接真实 Harbor/Kubernetes/Docker 做破坏性验证。
- 不处理与本次安全修复无关的既有 ESLint 质量债务；变更文件不得新增 lint 错误。

## 3. 总体架构

采用“统一策略服务 + 薄路由 + 明确资源映射”的结构：

1. `server/src/services/accessControl.ts` 提供纯授权判断和资源解析，不直接处理 HTTP。
2. `server/src/middleware/auth.ts` 只负责认证、当前用户加载和会话版本验证。
3. 路由通过统一授权服务判断角色、项目成员、资源 owner 和 action；列表使用相同服务过滤。
4. `server/src/services/k8s/policy.ts` 在真实或 mock apply 前执行同一套清单安全策略。
5. WebSocket 广播使用显式 audience；无 audience 的事件默认 admin-only。
6. 前端调用相同项目模型，提交 `projectId`，并只展示当前用户可见项目、namespace 和资源。

错误语义统一为：失效/缺失会话 401；已认证但越权 403；非法输入或清单 400；上游权限同步或结果核验失败 502；未就绪 503。

## 4. 数据模型与迁移

### 4.1 用户会话版本

`User` 增加持久化字段：

```ts
sessionVersion: number;
```

- 旧数据加载时默认为 0。
- 新用户从 0 开始。
- 角色更新、密码更新、用户删除前递增版本；删除后即使旧令牌仍存在，也因用户不存在而失败。
- access/refresh token 均携带 `type`、`id`、`sessionVersion`、`issuer`、`audience`。
- access token 有效期 15 分钟；refresh token 默认 30 天并继续轮换。
- 上线前签发的令牌没有版本和类型，统一失效，用户需重新登录。

### 4.2 项目资源映射

`TeamProject` 增加：

```ts
namespaces: string[];
```

`Deployment` 增加：

```ts
projectId?: string;
```

- 新部署和清单导入必须提交有效 `projectId`。
- 新工作负载写入 `teamwork/project-id` annotation；真实集群读取时优先据此还原项目。
- 新项目由 admin 显式维护允许的 namespace；空数组表示尚未开放部署。
- 项目创建/更新 UI 增加 namespace 白名单输入。

旧资源按以下顺序迁移或运行时解析：

1. 已有 `projectId` 且项目存在。
2. Deployment 的 `teamwork/project-id` annotation。
3. namespace 唯一匹配某个项目白名单。
4. 镜像中的 Harbor 项目唯一匹配 `TeamProject.harborProjectId`。
5. 仍无法唯一映射时保持未映射，仅 admin 可见和管理，不自动猜测归属。

Image 已有 `projectId`，授权解析需同时兼容 TeamProject ID、Harbor 数字 ID 和 Harbor 项目名。路由取得实时 Harbor 项目元数据后，交给统一授权服务解析，避免另建一套映射。

## 5. 授权矩阵

| 资源/操作 | admin | developer | viewer |
|---|---|---|---|
| 项目列表/详情 | 全部 | 所属项目 | 所属项目 |
| 项目管理/成员管理 | 允许 | 拒绝 | 拒绝 |
| 镜像/Harbor 项目读取 | 全部 | 所属项目 | 所属项目 |
| 镜像推送/部署/发布 | 全部项目 | 所属项目 | 拒绝 |
| 镜像删除、推送审批、发布回滚 | 允许 | 拒绝 | 拒绝 |
| 环境 | 全部 | 仅自己的环境 | 仅自己的环境，写操作仍按角色拒绝 |
| 审计读取/导出 | 全部 | 所属项目 | 拒绝 |
| 审计告警处理/通知清理 | 全部 | 仅所属项目的项目级事件；全局事件仅 admin | 拒绝 |
| 集群级节点/诊断 | 允许 | 按现有全局只读规则 | 拒绝 |
| 未映射旧业务资源 | 允许 | 拒绝 | 拒绝 |

关键规则：

- 列表与详情使用同一过滤逻辑，不能先暴露全量 ID 再靠详情拦截。
- 创建、更新、删除、发布、导出均重新解析目标项目，不只检查请求中的角色。
- 环境 heartbeat-guide、diagnostics、更新和删除必须检查 owner/admin。
- diagnostics 不返回心跳令牌或完整认证命令。
- 通用客户端活动日志写接口移除；活动日志仅由服务端业务操作产生。

## 6. 认证与会话设计

### 6.1 密钥与令牌

- 保留生产默认 JWT secret 启动失败和开发随机 secret 机制。
- access/refresh 使用相同密钥时，通过不同 `type + audience` 严格隔离；验证时限定 HS256。
- `verifyAccessToken` 只返回经验证的 claims，不直接信任其中的角色。
- `authMiddleware` 每次读取当前用户，比较 `sessionVersion`，再从 store 构造 `AuthUser`。
- refresh 流程同样检查用户和版本；refresh store 以 `jti` 为键并支持按用户撤销全部会话。
- 改密、降权、删除使用户全部 refresh token 失效。

### 6.2 密码策略

新增单一密码策略模块，供注册、邀请接受、个人改密和 bootstrap 使用：

- 至少 12 位，包含大小写字母、数字和特殊字符。
- 设置合理最大长度，拒绝常见默认值如 `change-me`、`demo123`。
- 改密后撤销包括当前会话在内的全部会话；前端清理本地认证状态并跳转登录页。

## 7. Kubernetes 安全策略

### 7.1 统一预检

`validateDeploymentManifestBundle` 与 `applyDeploymentManifestBundle` 共用策略结果；apply 必须再次校验，不能信任客户端预先调用 validate。

输入包括 `manifest`、`projectId`、当前用户和项目配置。每个文档检查：

- kind 必须在 allowlist。
- namespace 必须属于项目；Namespace kind 默认仅 admin，并禁止修改系统 namespace。
- Deployment/Job 禁止 privileged、allowPrivilegeEscalation、hostPID/hostIPC/hostNetwork、hostPath、危险 capabilities、未授权 ServiceAccount 和宿主路径挂载。
- 容器敏感环境变量必须来自允许的 Secret 引用；拒绝 `change-me` 等默认密码。
- Service 只允许 ClusterIP，并规范化 selector/ports。
- Ingress host 必须属于办公网域；强制覆盖 ingressClassName、办公网 CIDR 和 `teamwork/office-network-only`，忽略恶意输入 annotations。
- PVC/ConfigMap 仅允许在项目 namespace 中操作，并限制不可变字段和危险 patch。

### 7.2 失败行为

- 任一文档不安全时，不执行部分写入；先完成所有文档校验，再 apply。
- 返回结构化逐文档错误，HTTP 400。
- 集群 API 错误按现有错误处理返回，不将失败标记为已应用。
- 集群侧 RBAC 与 Pod Security 作为部署建议写入文档，但本次不声称已修改真实集群。

## 8. WebSocket 与 Agent

### 8.1 连接安全

`WebSocketServer` 增加：

- `maxPayload` 64 KiB，禁用不必要的 per-message deflate。
- 单 IP 连接数、总连接数和消息频率限制。
- 未认证连接短期超时；关闭时清理所有计数和订阅。
- Origin 复用 HTTP CORS 白名单；非浏览器无 Origin 的 Agent 仍需有效环境令牌。
- 用户 auth 后加载当前用户和会话版本；后续广播时重新验证用户仍有效。

### 8.2 频道受众

`broadcast(channel, data, audience)` 的 audience 支持：

```ts
{ projectId?: string; userId?: string; adminOnly?: boolean }
```

- 未提供 audience 时默认 `adminOnly: true`。
- image/deployment 事件携带项目；个人事件携带 userId。
- notification 增加用户/项目元数据；未归属的系统通知仅 admin。
- Agent 连接不能订阅用户频道，只接收直接派发给其环境的任务。
- 订阅和每次广播均校验受众，防止角色/成员变化后继续接收。

### 8.3 回执绑定与结果核验

pending 任务记录原始 `WSClient`、environmentId、userId 和随机回执 ID：

- `agent_push_result` 必须来自同一 WebSocket 对象和有效 agentSession。
- 回执 ID 使用 `crypto.randomBytes(32)`，不包含可预测时间戳。
- 非匹配连接返回错误并记录安全审计，不修改任务状态。
- 真实 provider 推送后查询 Harbor artifact，记录服务端取得的 digest/size；查询失败则任务失败。
- mock provider 使用明确 mock 结果；不再用 `Math.random` 冒充真实 digest。

## 9. Harbor 权限与传输安全

- `HARBOR_FAIL_OPEN` 默认 false；生产环境禁止开启。
- 角色变更、成员移除、用户删除调用 Harbor 失败时返回 502，并记录待对账状态。
- 平台用户变更与 Harbor 同步采用可重试操作记录，避免只写日志后丢失。
- 用户/项目 API 响应不得返回 password hash。
- 生产环境 `HARBOR_API_BASE_URL` 和 UI 地址必须为 HTTPS。
- 新增明确的 `PUBLIC_BASE_URL`，生产必须为 HTTPS；Agent endpoint 从该配置生成，不再信任请求 Host。
- 生产派生 `ws://` 或明文 Harbor 地址时启动失败。
- 不再向 Agent 下发平台全局 Harbor 密码。优先使用 Agent 本地 Docker 登录会话；短期 registry 凭据作为后续增强，不在本次虚构一个不可用的凭据系统。

## 10. 前端与其他修复

- 部署创建、清单导入和发布界面增加项目选择；namespace 选项随项目过滤。
- localStorage 草稿序列化前剔除 dependencyPassword 及任何敏感字段；退出登录清理历史敏感草稿。
- MySQL/PostgreSQL/Redis 不再提供默认或空密码；用户必须输入符合策略的密码，提交和生成清单前均验证。
- 密码修改界面显示与后端一致的密码要求。
- readiness 使用短 TTL 缓存和单飞刷新，不在每次 `/ready` 请求中启动 Docker；昂贵自检只由后台任务或受权限保护的接口执行。
- CSV 在结构转义前中和以空白加 `= + - @` 开头的单元格，所有导出共用同一 helper。
- `ENABLE_DEMO_USERS=true` 与 `NODE_ENV=production` 同时出现时启动失败；测试和本地演示仍可使用显式 demo 模式。
- 更新 `.env.example`、README 和相关操作文档，说明 PUBLIC_BASE_URL、项目 namespace、会话失效和失败关闭行为。

## 11. 依赖升级

分别升级根目录与 server 依赖并更新锁文件：

- Kubernetes client 迁移到修复版本并适配客户端响应/API 类型变化。
- Nodemailer 迁移到修复主版本，更新匹配类型定义并验证邀请邮件。
- 升级 Axios、ws、yaml、compression、morgan、Express/body-parser、uuid 及其他受影响生产依赖。
- 升级 Vite、PostCSS、zod 和构建链传递依赖。
- 使用精确兼容版本与正常 npm 依赖解析，不使用 `npm audit fix --force`。
- 升级后重新执行根目录与 server 的全量及 `--omit=dev` 审计；记录剩余公告和可达性，不隐瞒未解决项。

## 12. 测试设计

### 12.1 先写失败测试

新增或扩展 Jest/Supertest 测试，至少覆盖：

- 旧 access token 在降权、删除、改密后 401；refresh token 不能访问 API。
- viewer/非成员项目列表不可见，详情/写操作 403；admin 仍可管理未映射资源。
- viewer/其他 developer 读取或修改他人环境 403；diagnostics 不含 token。
- viewer 审计导出、告警处理、通知清理、通用日志写入 403/404。
- 未认证或错误 Agent 回执不能改变任务；原连接可以提交；跨用户/Agent 广播不可见。
- 特权、hostPath、系统 namespace、LoadBalancer、开放 Ingress 在 mock apply 前被拒绝，且 API stub 无调用。
- Harbor 同步失败返回 502，不报告权限变更成功。
- 弱密码、默认数据库密码、敏感 localStorage 草稿、CSV 公式和 readiness 缓存测试。

WebSocket 测试使用本机临时端口、内存 store 和虚构凭据，不执行 Docker。

### 12.2 功能与端到端回归

- 更新现有 76 项测试以提交 projectId/合法密码，保持原功能语义。
- 前后端 TypeScript 构建通过。
- 服务端 Jest 全量通过。
- 现有 Playwright 与本地 mock 工作流通过；必要时更新登录和项目选择步骤。
- 对变更文件运行 ESLint；记录仓库级既有 lint 债务，不将其误报为本次回归。
- 最终重新运行安全攻击场景，确认先前的 200/201 越权响应变为 401/403，伪造任务不再成功。

## 13. 上线与回滚

- 上线前备份持久化数据；迁移只增加字段和可逆映射，不删除旧资源。
- 明确通知用户重新登录；管理员检查未映射旧资源并补充项目归属。
- 生产配置先设置 HTTPS PUBLIC_BASE_URL/Harbor 地址、强 JWT secret 和失败关闭，再启动新版本。
- 若迁移异常，回滚代码并使用备份恢复新增字段；不得通过开启 demo、fail-open 或明文传输作为回滚手段。

## 14. 报告问题映射

| 审计项 | 设计章节 |
|---|---|
| 2.1 清单提权/网络绕过 | 4、7 |
| 2.2 环境令牌越权 | 5、8 |
| 2.3 旧 JWT 权限残留 | 4、6 |
| 2.4 Agent 回执伪造 | 8 |
| 2.5 Harbor 失败开放 | 9 |
| 2.6 项目授权未执行 | 4、5 |
| 2.7 WebSocket DoS/ws | 8、11 |
| 2.8 refresh/access 混用 | 6 |
| 2.9 跨用户广播 | 8 |
| 2.10 审计授权不一致 | 5 |
| 2.11 localStorage 密码 | 10 |
| 2.12 改密弱密码 | 6 |
| 2.13 明文 HTTP/WS | 9 |
| 2.14 readiness 子进程 DoS | 10 |
| 2.15 CSV 公式注入 | 10 |
| 2.16 演示账号生产保护 | 10 |
| 2.17 默认数据库密码 | 7、10 |
