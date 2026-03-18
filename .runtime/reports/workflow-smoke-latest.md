# TeamWork Workflow Smoke Report

- Generated At: 2026-03-18T21:40:22.746Z
- API Base: http://127.0.0.1:3001/api
- Result: passed
- Strict Ingress: false
- Total: 15
- Failed: 0
- Warning: 3

## Steps
- PASSED: 登录(admin) => zhangsan@company.com
- PASSED: 登录(developer) => lisi@company.com
- PASSED: 读取平台运行态 => k8s=mock, ingressDomain=ai-platform.office.local
- PASSED: 校验网络闭环策略 => workspaceClosure=true, outbound=disabled, externalDataExchange=blocked
- PASSED: 读取团队项目 => AI平台组 (1)
- PASSED: 管理员邀请成员 => invite-e2e-022469@company.com (mock)
- PASSED: 受邀成员激活账号 => invite-e2e-022469@company.com
- PASSED: 开发者提交镜像推送审批 => e2f66233-eaa5-4cd3-94c0-dc3b90374cd4
- WARNING: 管理员审批镜像推送 => 轻审批模式自动处理: executed
- PASSED: 阻止公网域名 Ingress => public.example.com 已被拒绝
- PASSED: 读取部署列表 => ai-model-prod (1)
- PASSED: 开发者提交发布审批 => 921a28c6-fb02-4a28-a073-0f8c639eb764
- WARNING: 管理员审批发布并执行 => 轻审批模式自动处理: approved
- PASSED: 下发平台办公网 Ingress => mock
- WARNING: 校验平台办公网 Ingress => mode=mock, verification=skipped
