# TeamWork Workflow Smoke Report

- Generated At: 2026-11-24T13:00:06.133Z
- API Base: http://127.0.0.1:3001/api
- Result: passed
- Strict Ingress: true
- Total: 17
- Failed: 0
- Warning: 0

## Steps
- PASSED: 登录(admin) => zhangsan@company.com
- PASSED: 登录(developer) => lisi@company.com
- PASSED: 读取平台运行态 => k8s=real, ingressDomain=ai-platform.office.local
- PASSED: 校验网络闭环策略 => workspaceClosure=true, outbound=disabled, externalDataExchange=blocked
- PASSED: 读取团队项目 => AI平台组 (1)
- PASSED: 管理员邀请成员 => invite-e2e-205312@company.com (mock)
- PASSED: 受邀成员激活账号 => invite-e2e-205312@company.com
- PASSED: 开发者提交镜像推送审批 => 45e9b4a7-0e66-45ef-ae57-9b3a2c20e22e
- PASSED: 管理员审批镜像推送 => executed / task=ed1de38f-42f2-4d27-b345-323fc70c5e12
- PASSED: 阻止公网域名 Ingress => public.example.com 已被拒绝
- PASSED: 准备发布 fixture 部署 => e2e-fixture (3ad24ed2-4afc-4845-894d-b7f3e12cc85f) image=host.docker.internal:5000/library/e2e-runner:v2
- PASSED: 读取部署列表 => e2e-fixture (3ad24ed2-4afc-4845-894d-b7f3e12cc85f)
- PASSED: 开发者提交发布审批 => 61da3c43-6c19-4031-82a8-e59d324848e9 -> host.docker.internal:5000/library/e2e-runner:v1
- PASSED: 管理员审批发布并执行 => approved
- PASSED: 下发平台办公网 Ingress => real
- PASSED: 校验平台办公网 Ingress => mode=real, verification=ready
- PASSED: 清理本轮 e2e 资源 => 3/3 已清理
