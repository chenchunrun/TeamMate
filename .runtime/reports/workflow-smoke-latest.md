# TeamWork Workflow Smoke Report

- Generated At: 2026-11-24T13:20:33.287Z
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
- PASSED: 管理员邀请成员 => invite-e2e-432180@company.com (mock)
- PASSED: 受邀成员激活账号 => invite-e2e-432180@company.com
- PASSED: 开发者提交镜像推送审批 => 01ed6224-b7ce-425e-85c2-6bd25d358dbd
- PASSED: 管理员审批镜像推送 => executed / task=7e3440b1-7d6c-4f2a-9d5e-876a2ad42ed8
- PASSED: 阻止公网域名 Ingress => public.example.com 已被拒绝
- PASSED: 准备发布 fixture 部署 => e2e-fixture (3ad24ed2-4afc-4845-894d-b7f3e12cc85f) image=host.docker.internal:5000/library/e2e-runner:v1
- PASSED: 读取部署列表 => e2e-fixture (3ad24ed2-4afc-4845-894d-b7f3e12cc85f)
- PASSED: 开发者提交发布审批 => cb87866f-bad0-42e8-ba8a-845f52235524 -> host.docker.internal:5000/library/e2e-runner:v2
- PASSED: 管理员审批发布并执行 => approved
- PASSED: 下发平台办公网 Ingress => real
- PASSED: 校验平台办公网 Ingress => mode=real, verification=ready
- PASSED: 清理本轮 e2e 资源 => 3/3 已清理
