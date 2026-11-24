# TeamWork Real Ready Acceptance

- Generated At: 2026-11-24T13:00:06.326Z
- Base URL: http://127.0.0.1:3001
- Result: passed
- Failed: 0
- Warning: 0

## Checks
- PASSED: 登录管理员 => zhangsan@company.com
- PASSED: 运行态检查(harbor) => provider=real, configured=true, missing=-
- PASSED: 运行态检查(k8s) => provider=real, configured=true, missing=-
- PASSED: 运行态检查(imagePush) => provider=docker-cli, configured=true, missing=-
- PASSED: 执行 preflight-real => platform preflight passed
- PASSED: 执行 acceptance:local:strict => strict acceptance gate passed
