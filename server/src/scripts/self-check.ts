import 'dotenv/config';
import { runProviderSelfCheck } from '../services/selfCheck';

async function main() {
  const report = await runProviderSelfCheck();

  console.log('TeamWork provider self-check');
  report.results.forEach((result) => {
    const marker = result.status === 'passed' ? '[PASS]' : result.status === 'skipped' ? '[SKIP]' : '[FAIL]';
    console.log(`${marker} ${result.name} (${result.provider}) - ${result.details}`);
  });
  console.log(
    `[SUMMARY] total=${report.summary.total} passed=${report.summary.passed} skipped=${report.summary.skipped} failed=${report.summary.failed}`
  );

  const hasFailure = report.results.some((result) => result.status === 'failed');
  if (hasFailure) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error('[FAIL] self-check', error);
  process.exit(1);
});
