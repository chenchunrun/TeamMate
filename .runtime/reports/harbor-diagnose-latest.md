# Harbor Diagnose Report

- Generated At: 2026-03-18T04:32:41.455Z
- Strict Mode: true
- Target: harbor.company.local:443
- Failed/Total: 2/6

## Checks

- [PASS] 主机 DNS: harbor.company.local -> 10.10.0.10
- [FAIL] 主机 TCP: timeout harbor.company.local:443
- [PASS] K8s 节点容器发现: smarthoneypot-control-plane
- [PASS] 节点 DNS: 10.10.0.10      harbor.company.local
10.10.0.10      harbor.company.local
- [PASS] 节点 TCP: 节点缺少 nc，跳过该项（不计失败）
- [FAIL] 主机 HTTPS: % Total    % Received % Xferd  Average Speed   Time    Time     Time  Current
                                 Dload  Upload   Total   Spent    Left  Speed
  0     0    0     0    0     0      0      0 --:--:-- --:--:-- --:--:--     0  0     0    0     0    0     0      0      0 --:--:-- --:--:-- --:--:--     0  0     0    0     0    0     0      0      0 --:--:--  0:00:01 --:--:--     0  0     0    0     0    0     0      0      0 --:--:--  0:00:02 --:--:--     0  0     0    0     0    0     0      0      0 --:--:--  0:00:03 --:--:--     0
curl: (28) Resolving timed out after 3001 milliseconds

