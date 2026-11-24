# TeamWork Workflow Smoke Report

- Generated At: 2026-11-24T12:45:19.816Z
- API Base: http://127.0.0.1:3001/api
- Result: passed
- Strict Ingress: false
- Total: 15
- Failed: 0
- Warning: 0

## Steps
- PASSED: 登录(admin) => zhangsan@company.com
- PASSED: 登录(developer) => lisi@company.com
- PASSED: 读取平台运行态 => k8s=real, ingressDomain=ai-platform.office.local
- PASSED: 校验网络闭环策略 => workspaceClosure=true, outbound=disabled, externalDataExchange=blocked
- PASSED: 读取团队项目 => AI平台组 (1)
- PASSED: 管理员邀请成员 => invite-e2e-319045@company.com (mock)
- PASSED: 受邀成员激活账号 => invite-e2e-319045@company.com
- PASSED: 开发者提交镜像推送审批 => f300b13d-a953-4a21-9784-ebb100284297
- PASSED: 管理员审批镜像推送 => executed / task=1ffa41c1-dfca-4cfa-8fd1-9860123d51e7
- PASSED: 阻止公网域名 Ingress => public.example.com 已被拒绝
- PASSED: 读取部署列表 => coredns (89b56d66-5bee-425b-95a9-8fe800ab6eec)
- PASSED: 开发者提交发布审批 => 15b5f65c-e5b8-44ac-9c9e-406ac8237675
- PASSED: 管理员审批发布并执行 => approved
- PASSED: 下发平台办公网 Ingress => real
- PASSED: 校验平台办公网 Ingress => mode=real, verification=ready
