# TeamWork Real Env Check

- Generated At: 2026-11-24T05:41:12.756Z
- Env Path: /Users/newmba/TeamWork/server/.env
- Result: passed
- Failed: 0

## Checks
- PASS: 模式检查(HARBOR_PROVIDER) => current=real, expected=real
- PASS: 模式检查(K8S_PROVIDER) => current=real, expected=real
- PASS: 模式检查(IMAGE_PUSH_PROVIDER) => current=docker-cli, expected=docker-cli|workstation-agent|real
- PASS: 配置项(HARBOR_API_BASE_URL) => 已配置
- PASS: 配置项(HARBOR_UI_BASE_URL) => 已配置
- PASS: 配置项(HARBOR_USERNAME) => 已配置
- PASS: 配置项(HARBOR_PASSWORD) => 已配置
- PASS: 配置项(KUBECONFIG) => 已配置
- PASS: 配置项(OFFICE_INGRESS_DOMAIN) => 已配置
- PASS: 配置项(OFFICE_INGRESS_CLASS) => 已配置
- PASS: 配置项(OFFICE_NETWORK_CIDRS) => 已配置
- PASS: 文件检查(KUBECONFIG) => path=/Users/newmba/TeamWork/.runtime/kubeconfig-real.yaml
- PASS: 网络检查(Harbor DNS) => 127.0.0.1 -> 127.0.0.1
- PASS: 网络检查(Harbor TCP) => connected 127.0.0.1:5000

