import YAML from 'yaml';
import { buildStableManifest, buildCandidateManifest } from '../services/applicationEnvironments/manifests';
import type { UatApplicationConfig } from '../services/applicationEnvironments/manifests';
import type { ApplicationEnvironment } from '../services/operations/types';

// Found by the first real run: a pushed image is recorded with its tag, and the
// manifest appended the tag again — `…:v1:v1`, a name no node can pull.

const environment = {
  id: 'env-1',
  name: 'uat-1a2b3c4d',
  namespace: 'uat-ns',
  projectId: '1a2b3c4d-0000-4000-8000-000000000000',
  officeHost: 'uat-1a2b3c4d.office.example.com',
  status: 'ready',
  createdBy: '1',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
} as unknown as ApplicationEnvironment;

const config: UatApplicationConfig = { appName: 'app', port: 8080, replicas: 1, healthPath: '/health', protocol: 'http' };

function deploymentImage(manifest: string): string {
  const deployment = YAML.parseAllDocuments(manifest)
    .map((document) => document.toJS() as { kind?: string })
    .find((document) => document.kind === 'Deployment') as { spec: { template: { spec: { containers: Array<{ image: string }> } } } };
  return deployment.spec.template.spec.containers[0].image;
}

const cases: Array<[string, { image: string; tag: string }, string]> = [
  ['a pushed image, recorded with its tag', { image: 'host.docker.internal:5000/uat-smoke/uat-smoke-20261204:v1', tag: 'v1' }, 'host.docker.internal:5000/uat-smoke/uat-smoke-20261204:v1'],
  ['a name without a tag', { image: 'registry.example.com/app', tag: 'v1' }, 'registry.example.com/app:v1'],
  ['a registry with a port and no tag', { image: 'host.docker.internal:5000/uat-smoke/app', tag: 'v2' }, 'host.docker.internal:5000/uat-smoke/app:v2'],
  ['an image pinned by digest', { image: 'registry.example.com/app@sha256:abc', tag: 'v1' }, 'registry.example.com/app@sha256:abc'],
];

describe.each([
  ['stable', buildStableManifest],
  ['candidate', buildCandidateManifest],
] as const)('the image in a %s manifest', (_kind, build) => {
  it.each(cases)('is %s', (_case, version, expected) => {
    expect(deploymentImage(build(environment, version, config))).toBe(expected);
  });
});
