# TeamWork Closed Loop Report

- Generated At: 2026-03-18T08:32:17.499Z
- API Base: http://127.0.0.1:3001/api
- Result: passed
- Total: 18
- Failed: 0
- Warning: 1

## Steps
- PASSED: 登录(admin) => zhangsan@company.com
- PASSED: 登录(developer) => lisi@company.com
- PASSED: 读取平台运行态 => harbor=real, k8s=real
- PASSED: 读取团队项目 => AI平台组(1)
- PASSED: 管理员邀请成员 => closed-loop-576216@company.com
- PASSED: 受邀成员激活账号 => closed-loop-576216@company.com
- PASSED: 开发机注册(admin) => agent-10-202-17-74 -> b8279a00-194a-4f83-a074-8e8e1f38ea02
- PASSED: 开发机心跳(admin) => agent-10-202-17-74 heartbeat ok
- PASSED: 开发机注册(developer) => agent-10-202-17-239 -> ee9e8618-8913-478d-8fd5-b2634df98089
- PASSED: 开发机心跳(developer) => agent-10-202-17-239 heartbeat ok
- PASSED: 镜像推送审批 => cb9657b0-a5f3-40bc-ae02-4f640207be14 -> task=40719e32-04a8-4782-9edd-a5466346c86b
- PASSED: 创建部署 => closed-loop-deploy-576216(cec3f3ab-709f-493e-b510-2296b8ae6419)
- PASSED: 重启部署 => cec3f3ab-709f-493e-b510-2296b8ae6419
- PASSED: 停止部署 => cec3f3ab-709f-493e-b510-2296b8ae6419
- WARNING: 发布审批流 => Release rollout verification failed, deployment rolled back
- PASSED: 清理部署 => cec3f3ab-709f-493e-b510-2296b8ae6419
- PASSED: 清理开发机绑定 => b8279a00-194a-4f83-a074-8e8e1f38ea02
- PASSED: 清理开发机绑定 => ee9e8618-8913-478d-8fd5-b2634df98089
