import 'dotenv/config';
import { runRealModePreflight, type PreflightStepResult } from '../services/preflight';

function printResult(result: PreflightStepResult) {
  const marker = result.status === 'passed' ? '[PASS]' : result.status === 'skipped' ? '[SKIP]' : '[FAIL]';
  console.log(`${marker} ${result.name} - ${result.detail}`);
}

async function main() {
  console.log('TeamWork real-mode preflight');
  const report = await runRealModePreflight({
    namespace: process.env.K8S_SMOKE_NAMESPACE || 'default',
    enableWrite: process.env.K8S_SMOKE_ENABLE_WRITE === 'true',
    image: process.env.K8S_SMOKE_IMAGE,
  });
  console.log(
    `providers harbor=${report.providers.harbor} k8s=${report.providers.k8s} monitor=${report.providers.monitor} imagePush=${report.providers.imagePush}`
  );
  report.results.forEach(printResult);
  console.log(
    `[SUMMARY] total=${report.summary.total} passed=${report.summary.passed} skipped=${report.summary.skipped} failed=${report.summary.failed}`
  );

  if (report.summary.failed > 0) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error('[FAIL] preflight-real', error);
  process.exit(1);
});
