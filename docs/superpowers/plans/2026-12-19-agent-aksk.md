# TeamWork 智能体 AK/SK 凭据体系实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 平台身份模型明确为两类：人类（用户名+密码，现状保留）与智能体（AK/SK 签名凭据）。SecretKey 永不上线、可独立轮换、时间戳+nonce 防重放；现有 `twk_` Bearer 令牌并行保留（过渡期）。

**Architecture:** 新服务 `agentKeys` 镜像 `apiTokens` 的结构与授权语义：验签成功后产出与 `twk_` 完全相同的 `AuthUser + apiToken` 元数据，`requireScope` / `assertApiTokenProject` / `canReachProject` 零改动复用。SK 服务端 AES-256-GCM 加密存储（`secretBox`），主密钥沿用 dev-secret 文件模式。签名走专用头 `X-TAK-*`，不占用 Authorization。

**Tech Stack:** TypeScript、Express、crypto（createHmac/timingSafeEqual/createCipheriv）、better-sqlite3 documentStore、React、Jest。

## Global Constraints

- 签名规范 v1：stringToSign = `[METHOD, 原样 path+query, sha256hex(rawBody 或 ''), timestamp, nonce].join('\n')`；Signature = HMAC-SHA256(SK 完整字符串, stringToSign) hex；头为 `X-TAK-Key` / `X-TAK-Timestamp`(epoch 秒) / `X-TAK-Nonce`(≤64) / `X-TAK-Signature`(hex)。
- 时间窗 ±300 秒；nonce 全局一次性（内存 Map，单进程前提；重启清空可接受并写入文档）。
- SK 仅在创建/轮换响应中出现一次；落盘只有 AES-256-GCM 密文；列表/日志不得回显。日志脱敏正则已覆盖 access_key/secret 字段名。
- 验签失败返回 401 + 稳定 code：unknown_key / key_revoked / key_expired / expired_timestamp / replayed_nonce / invalid_signature。
- 主密钥：env `AGENT_KEY_MASTER_KEY`（32 字节 base64）优先；否则 `.runtime/agent-key-master.key`（0600，load-or-generate）；production 无 env 则抛错（与 JWT_SECRET 同一立场）。
- 工作站 Agent 的每机器凭据（绑定/心跳令牌）**不动**；`twk_` API token 并行保留。
- 每个任务先写并观察失败测试，再写最小实现；完整回归通过前不得宣称完成。

## Review Focus

- 重放：同一签名（同 nonce）第二次请求必须 401 `replayed_nonce`。
- 体积哈希：JSON 请求体必须按原始字节哈希（rawBody 捕获），不受键序/空白影响——篡改体必须 `invalid_signature`。
- 授权即时性：SK 轮换后旧 SK 立即失效；sessionVersion 变更、吊销、过期后立即 401。
- scope/项目围栏复用：签名请求必须与 `twk_` 走完全相同的 `requireScope` / `assertApiTokenProject` 判定。

---

### Task 1: 计划文档与工作区

- [ ] 本文档提交在 `agent-aksk` 分支（worktree `.worktrees/agent-aksk`，基于 `e0b71d8`）。

### Task 2: secretBox + agentKeys 服务

**Files:**
- Add: `server/src/services/secretBox.ts`
- Add: `server/src/services/agentKeys.ts`
- Modify: `server/src/services/persistence/documentStore.ts`（DOCUMENT_NAMES 增加 `agent-access-keys`）
- Add: `server/src/tests/security-agent-keys.test.ts`

- [ ] 红测试：签发形状（`tak_`/`tsk_` 前缀）、列表脱敏、落盘含密文不含明文、到期（`jest.spyOn(Date,'now')`）、吊销、轮换后旧 SK 失效、主密钥文件 0600。
- [ ] 实现：`create/list/revoke/rotateSecret/verifyRequest`；记录 `{id,userId,name,accessKeyId,secretCiphertext,secretRotatedAt,sessionVersion,expiresAt,createdAt,lastUsedAt?,revokedAt?,scopes?,projectIds?,clientType?}`；scope 常量复用 `ALLOWED_API_TOKEN_SCOPES`；`lastUsedAt` 60 秒节流（同 apiTokens）。

### Task 3: 验签接入

**Files:**
- Modify: `server/src/middleware/auth.ts`（`resolveRequestAuthUser` X-TAK 分支）
- Modify: `server/src/index.ts`（express.json verify 捕获 rawBody；CORS allowedHeaders += 4 头）
- Add: `server/src/tests/security-agent-key-signing.test.ts`

- [ ] 红测试：签名 GET `/api/auth/me` 200（apiToken 元数据正确）；带 JSON 体 POST 200；篡改签名/过期时间戳/重放 nonce/未知 AK 各 401；scope 围栏 403；sessionVersion 变更后 401。
- [ ] 实现：`X-TAK-Signature` 存在即走验签；失败原因映射为 401 code；无体请求哈希空串。

### Task 4: 管理 API

**Files:**
- Modify: `server/src/routes/auth.ts`（POST/GET `/api/auth/agent-keys`、`POST /:id/rotate-secret`、`DELETE /:id`，全部 admin + activity log）

- [ ] 测试并入 security-agent-keys：创建 201 含一次性 SK、轮换返回新 SK、列表无密文、吊销 404 语义。

### Task 5: 客户端签名

**Files:**
- Modify: `tools/agent-contracts.mjs`（导出 `signRequest`；`callApi` 接受 `accessKeyId`+`secretKey`）
- Modify: `tools/agent-adapter.mjs`（`normalizeOptions` 透传 + env `TEAMWORK_ACCESS_KEY_ID`/`TEAMWORK_SECRET_KEY`；仅剩 token 时保持 Bearer）

- [ ] 有可导入的 tools 测试模式则补一例；否则由 Task 8 端到端覆盖。

### Task 6: 前端管理界面

**Files:**
- Modify: `src/lib/api.ts`（list/create/rotate/revoke 方法）
- Modify: `src/components/platform/PlatformSettings.tsx`（新增“智能体凭据（AK/SK）”区块：列表/创建/轮换/吊销，一次性 SK 弹层 + 复制 + 不再显示警示）

- [ ] `npm run build` + tsc 通过；文案随现有中文风格。

### Task 7: 文档

- [ ] README：工作站 Agent 节、适配器节（新增 AK/SK env 与签名规范小节，`twk_` 标注为过渡）；`docs/平台操作手册.md` 10.1。

### Task 8: 回归与端到端验证

- [ ] worktree 内全量 Jest + tsc + eslint（改动文件）+ 前端 build。
- [ ] 端到端脚本（不触真实环境）：临时 mock-provider 实例（独立 .env + 临时 DB，空闲端口）→ admin 登录建 AK → `tools/agent-adapter.mjs` 以 AK/SK 走 `workspace_register → delivery_create`（mock 路径）→ 轮换后旧凭据失败 → 吊销后 401 → 清理。
- [ ] 汇报用户；合并回 main 待用户指令。
