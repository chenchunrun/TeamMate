# TeamWork Workflow Smoke Report

- Generated At: 2026-11-24T06:09:25.472Z
- API Base: http://127.0.0.1:3001/api
- Result: passed
- Strict Ingress: true
- Total: 15
- Failed: 0
- Warning: 0

## Steps
- PASSED: 登录(admin) => zhangsan@company.com
- PASSED: 登录(developer) => lisi@company.com
- PASSED: 读取平台运行态 => k8s=real, ingressDomain=ai-platform.office.local
- PASSED: 校验网络闭环策略 => workspaceClosure=true, outbound=disabled, externalDataExchange=blocked
- PASSED: 读取团队项目 => AI平台组 (1)
- PASSED: 管理员邀请成员 => invite-e2e-564891@company.com (mock)
- PASSED: 受邀成员激活账号 => invite-e2e-564891@company.com
- PASSED: 开发者提交镜像推送审批 => 7682a9ba-c786-46dd-a9d0-7c43f120ca22
- PASSED: 管理员审批镜像推送 => executed / task=c4f0739c-1a7f-4911-926f-aaec36f3a38f
- PASSED: 阻止公网域名 Ingress => public.example.com 已被拒绝
- PASSED: 读取部署列表 => coredns (89b56d66-5bee-425b-95a9-8fe800ab6eec)
- PASSED: 开发者提交发布审批 => 491b74e1-2664-4982-bf5a-ac61c0e09d3c
- PASSED: 管理员审批发布并执行 => approved
- PASSED: 下发平台办公网 Ingress => real
- PASSED: 校验平台办公网 Ingress => mode=real, verification=ready
