import { mkdirSync, writeFileSync } from 'fs';
import { dirname, resolve } from 'path';
import { buildPlatformOfficeIngressManifestYaml } from '../services/platformIngressManifest';

function run() {
  const outputPath = process.argv[2]
    ? resolve(process.argv[2])
    : resolve(process.cwd(), '.runtime', 'platform-office-ingress.yaml');
  const yamlText = buildPlatformOfficeIngressManifestYaml();
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, yamlText, 'utf-8');
  console.log(`platform office-only ingress manifest generated: ${outputPath}`);
}

run();
