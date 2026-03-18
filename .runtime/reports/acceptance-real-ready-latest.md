# TeamWork Real Ready Acceptance

- Generated At: 2026-03-18T04:03:37.135Z
- Base URL: http://127.0.0.1:3001
- Result: passed
- Failed: 0
- Warning: 1

## Checks
- PASSED: 登录管理员 => zhangsan@company.com
- PASSED: 运行态检查(harbor) => provider=real, configured=true, missing=-
- PASSED: 运行态检查(k8s) => provider=real, configured=true, missing=-
- PASSED: 运行态检查(imagePush) => provider=docker-cli, configured=true, missing=-
- WARNING: 执行 preflight-real => 仅 Harbor 失败，按 ACCEPTANCE_ALLOW_HARBOR_FAILURE=true 放行 (Provider 自检-Harbor)
- PASSED: 执行 acceptance:local:strict => strict acceptance gate passed
