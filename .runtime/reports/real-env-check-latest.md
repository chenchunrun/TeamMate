# TeamWork Real Env Check

- Generated At: 2026-03-18T03:31:19.464Z
- Env Path: /Users/newmba/Downloads/TeamWork/server/.env
- Result: failed
- Failed: 2

## Checks
- PASS: 模式检查(HARBOR_PROVIDER) => current=real, expected=real
- PASS: 模式检查(K8S_PROVIDER) => current=real, expected=real
- PASS: 模式检查(IMAGE_PUSH_PROVIDER) => current=docker-cli, expected=docker-cli|real
- PASS: 配置项(HARBOR_API_BASE_URL) => 已配置
- PASS: 配置项(HARBOR_UI_BASE_URL) => 已配置
- PASS: 配置项(HARBOR_USERNAME) => 已配置
- PASS: 配置项(HARBOR_PASSWORD) => 已配置
- PASS: 配置项(KUBECONFIG) => 已配置
- PASS: 配置项(OFFICE_INGRESS_DOMAIN) => 已配置
- PASS: 配置项(OFFICE_INGRESS_CLASS) => 已配置
- PASS: 配置项(OFFICE_NETWORK_CIDRS) => 已配置
- PASS: 文件检查(KUBECONFIG) => path=/Users/newmba/.kube/config
- FAIL: 网络检查(Harbor DNS) => harbor.company.local - getaddrinfo ENOTFOUND harbor.company.local
- FAIL: 网络检查(Harbor TCP) => timeout harbor.company.local:443

