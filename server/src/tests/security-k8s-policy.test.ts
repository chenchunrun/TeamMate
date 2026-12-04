import { store } from '../services/store';
import type { AuthUser } from '../types';
import { applyDeploymentManifestBundle } from '../services/k8s/manifests';
import { validateManifestDocuments } from '../services/k8s/policy';

function admin(): AuthUser {
  const user = store.getUserById('1')!;
  return {
    id: user.id, email: user.email, name: user.name, role: user.role,
    avatar: user.avatar, sessionVersion: user.sessionVersion,
  };
}

type TestDeployment = {
  apiVersion: string;
  kind: string;
  metadata: { name: string; namespace: string; annotations?: Record<string, string> };
  spec: {
    replicas: number;
    template: {
      spec: {
        hostPID?: boolean;
        hostIPC?: boolean;
        hostNetwork?: boolean;
        serviceAccountName?: string;
        volumes?: Array<Record<string, unknown>>;
        containers: Array<{
          name: string;
          image: string;
          env?: Array<Record<string, unknown>>;
          securityContext?: Record<string, unknown>;
        }>;
      };
    };
  };
};

function deploymentDoc(): TestDeployment {
  return {
    apiVersion: 'apps/v1',
    kind: 'Deployment',
    metadata: { name: 'secure-app', namespace: 'secure-ns' },
    spec: {
      replicas: 1,
      template: {
        spec: {
          containers: [{
            name: 'app', image: 'harbor.example.com/ai-platform/app:v1',
            env: [{ name: 'DB_PASSWORD', valueFrom: { secretKeyRef: { name: 'app-secret', key: 'password' } } }],
          }],
        },
      },
    },
  };
}

function secretDoc() {
  return {
    apiVersion: 'v1',
    kind: 'Secret',
    metadata: { name: 'app-secret', namespace: 'secure-ns' },
    type: 'Opaque',
    stringData: { password: 'random-generated-test-password' },
  };
}

function project() {
  return store.createTeamProject({
    name: `Policy-${Date.now()}-${Math.random()}`,
    harborProjectId: `policy-${Date.now()}`,
    members: ['1'],
    namespaces: ['secure-ns'],
  });
}

describe('Kubernetes manifest security policy', () => {
  it('rejects privileged and host-integrated workloads', () => {
    const cases = [
      { hostPID: true },
      { hostIPC: true },
      { hostNetwork: true },
      { serviceAccountName: 'cluster-admin' },
      { volumes: [{ name: 'host', hostPath: { path: '/' } }] },
      { containers: [{ name: 'app', image: 'app:v1', securityContext: { privileged: true } }] },
      { containers: [{ name: 'app', image: 'app:v1', securityContext: { allowPrivilegeEscalation: true } }] },
      { containers: [{ name: 'app', image: 'app:v1', securityContext: { capabilities: { add: ['SYS_ADMIN'] } } }] },
    ];

    for (const podSpec of cases) {
      const doc = deploymentDoc();
      doc.spec.template.spec = { ...doc.spec.template.spec, ...podSpec };
      const result = validateManifestDocuments([doc], project(), admin());
      expect(result.valid).toBe(false);
    }
  });

  it('rejects namespaces outside the selected project', () => {
    const doc = deploymentDoc();
    doc.metadata.namespace = 'kube-system';
    expect(validateManifestDocuments([doc], project(), admin()).valid).toBe(false);
  });

  it('rejects externally exposed Services and untrusted Ingress policy', () => {
    const service = {
      kind: 'Service', metadata: { name: 'public', namespace: 'secure-ns' },
      spec: { type: 'LoadBalancer', ports: [{ port: 80 }] },
    };
    const ingress = {
      kind: 'Ingress', metadata: { name: 'public', namespace: 'secure-ns' },
      spec: { rules: [{ host: 'public.example.com' }] },
    };

    expect(validateManifestDocuments([service], project(), admin()).valid).toBe(false);
    expect(validateManifestDocuments([ingress], project(), admin()).valid).toBe(false);
  });

  it('rejects inline secrets and known default passwords', () => {
    const inline = deploymentDoc();
    inline.spec.template.spec.containers[0].env = [{ name: 'API_TOKEN', value: 'secret-value' }];
    const fallback = deploymentDoc();
    fallback.spec.template.spec.containers[0].env = [{ name: 'DB_PASSWORD', value: 'change-me' }];

    expect(validateManifestDocuments([inline], project(), admin()).valid).toBe(false);
    expect(validateManifestDocuments([fallback], project(), admin()).valid).toBe(false);
  });

  it('accepts a Secret consumed through secretKeyRef', () => {
    const result = validateManifestDocuments([secretDoc(), deploymentDoc()], project(), admin());

    expect(result.errors).toEqual([]);
    expect(result.valid).toBe(true);
  });

  it('applies a new Secret through the real import path', async () => {
    const createSecret = jest.fn().mockResolvedValue({});
    const ctx = {
      mode: 'real' as const,
      appsApi: {},
      coreApi: {
        readNamespacedSecret: jest.fn().mockRejectedValue({ code: 404 }),
        createNamespacedSecret: createSecret,
      },
      networkingApi: {},
    };
    const selected = project();

    const result = await applyDeploymentManifestBundle(
      ctx as never,
      JSON.stringify(secretDoc()),
      '1',
      selected.id,
      admin()
    );

    expect(result.applied).toEqual([
      { kind: 'Secret', namespace: 'secure-ns', name: 'app-secret', action: 'created' },
    ]);
    expect(createSecret).toHaveBeenCalledWith({
      namespace: 'secure-ns',
      body: expect.objectContaining({ kind: 'Secret', stringData: { password: 'random-generated-test-password' } }),
    });
  });

  it('tracks a Secret through the mock import path', async () => {
    const selected = project();

    const result = await applyDeploymentManifestBundle(
      { mode: 'mock' } as never,
      JSON.stringify(secretDoc()),
      '1',
      selected.id,
      admin()
    );

    expect(result.applied).toEqual([
      { kind: 'Secret', namespace: 'secure-ns', name: 'app-secret', action: 'created' },
    ]);
  });

  it('rejects known default credentials stored in Secret data', () => {
    const plainText = secretDoc();
    plainText.stringData.password = 'change-me';
    const encodedWithData = {
      apiVersion: 'v1',
      kind: 'Secret',
      metadata: { name: 'app-secret', namespace: 'secure-ns' },
      type: 'Opaque',
      data: { password: Buffer.from('demo123').toString('base64') },
    };

    const plainResult = validateManifestDocuments([plainText], project(), admin());
    const encodedResult = validateManifestDocuments([encodedWithData], project(), admin());
    expect(plainResult.valid).toBe(false);
    expect(encodedResult.valid).toBe(false);
    expect(plainResult.errors.some((error) => error.reason.includes('默认凭据'))).toBe(true);
    expect(encodedResult.errors.some((error) => error.reason.includes('默认凭据'))).toBe(true);
  });

  it('rejects an out-of-project Secret before any cluster write', async () => {
    const createSecret = jest.fn();
    const secret = secretDoc();
    secret.metadata.namespace = 'kube-system';
    const ctx = {
      mode: 'real' as const,
      appsApi: {},
      coreApi: { createNamespacedSecret: createSecret },
      networkingApi: {},
    };
    const selected = project();

    const result = await applyDeploymentManifestBundle(
      ctx as never,
      JSON.stringify(secret),
      '1',
      selected.id,
      admin()
    );

    expect(result.applied).toEqual([]);
    expect(result.skipped.some((item) => item.reason.includes('namespace 不在所选项目白名单中'))).toBe(true);
    expect(createSecret).not.toHaveBeenCalled();
  });

  it('normalizes a valid Service and office-only Ingress', () => {
    const docs = [
      deploymentDoc(),
      { kind: 'Service', metadata: { name: 'app', namespace: 'secure-ns' }, spec: { ports: [{ port: 80 }] } },
      {
        kind: 'Ingress',
        metadata: {
          name: 'app', namespace: 'secure-ns',
          annotations: { 'nginx.ingress.kubernetes.io/whitelist-source-range': '0.0.0.0/0' },
        },
        spec: { rules: [{ host: 'app.ai-platform.office.local' }] },
      },
    ];
    const result = validateManifestDocuments(docs, project(), admin());

    expect(result.errors).toEqual([]);
    expect(result.valid).toBe(true);
    const service = result.documents[1] as unknown as { spec: { type: string } };
    const ingress = result.documents[2] as unknown as { metadata: { annotations: Record<string, string> } };
    const deployment = result.documents[0] as unknown as { metadata: { annotations: Record<string, string> } };
    expect(service.spec.type).toBe('ClusterIP');
    expect(ingress.metadata.annotations['nginx.ingress.kubernetes.io/whitelist-source-range']).not.toBe('0.0.0.0/0');
    expect(deployment.metadata.annotations['teamwork/project-id']).toBeDefined();
  });

  it('applies no documents when a mixed bundle contains a malicious document', async () => {
    const malicious = deploymentDoc();
    malicious.spec.template.spec.hostPID = true;
    const createDeployment = jest.fn();
    const ctx = {
      mode: 'real' as const,
      appsApi: { createNamespacedDeployment: createDeployment },
      coreApi: {},
      networkingApi: {},
    };
    const selected = project();
    const manifest = `${JSON.stringify(deploymentDoc())}\n---\n${JSON.stringify(malicious)}`;

    const result = await applyDeploymentManifestBundle(ctx as never, manifest, '1', selected.id, admin());

    expect(result.applied).toEqual([]);
    expect(result.skipped.length).toBeGreaterThan(0);
    expect(createDeployment).not.toHaveBeenCalled();
  });
});
