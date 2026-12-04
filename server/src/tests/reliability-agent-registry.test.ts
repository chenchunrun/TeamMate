import { AgentRegistry } from '../services/agentRegistry';
import { ReliableOperationsStore } from '../services/operations/store';

function registryHarness(now = Date.now()) {
  let raw: string | null = null;
  const persistence = {
    load: () => raw,
    save: (value: string) => { raw = value; },
  };
  const store = new ReliableOperationsStore(persistence);
  let currentTime = now;
  return {
    store,
    readRaw: () => raw,
    registry: () => new AgentRegistry(store, () => currentTime),
    setNow: (value: number) => { currentTime = value; },
  };
}

const credentialOptions = {
  protocolVersion: 'teamwork.agent.v1',
  clientType: 'codex' as const,
  capabilities: ['docker.inventory', 'image.push'],
};

describe('persistent agent registry', () => {
  it('authenticates an existing credential after a registry restart without storing plaintext', () => {
    const harness = registryHarness();
    const issued = harness.registry().issueCredential('env-codex', credentialOptions);
    const restarted = harness.registry();

    const authenticated = restarted.authenticate({
      environmentId: 'env-codex',
      token: issued.token,
      protocolVersion: 'teamwork.agent.v1',
    });

    expect(authenticated).toEqual({
      environmentId: 'env-codex',
      protocolVersion: 'teamwork.agent.v1',
      clientType: 'codex',
      capabilities: ['docker.inventory', 'image.push'],
    });
    expect(JSON.parse(harness.readRaw() || '{}').agents[0].credentialHash).toHaveLength(64);
    expect(harness.readRaw()).not.toContain(issued.token);
  });

  it('persists one-time binding sessions and rejects replay or expiry', () => {
    const harness = registryHarness(1_000_000);
    const session = harness.registry().createBindingSession({
      userId: '1',
      userName: '张三',
      deviceName: 'codex-workstation',
    });
    const restarted = harness.registry();
    expect(restarted.consumeBindingSession(session.token).deviceName).toBe('codex-workstation');
    expect(() => restarted.consumeBindingSession(session.token)).toThrow('Binding token already used');

    const expired = restarted.createBindingSession({
      userId: '1', userName: '张三', deviceName: 'expired-workstation',
    });
    harness.setNow(1_000_000 + 30 * 60 * 1000 + 1);
    expect(() => harness.registry().consumeBindingSession(expired.token)).toThrow('Binding token expired');
  });

  it('revokes old credentials after rotation and unbind', () => {
    const harness = registryHarness();
    const registry = harness.registry();
    const original = registry.issueCredential('env-rotate', credentialOptions);
    const rotated = registry.rotateCredential('env-rotate', credentialOptions);

    expect(() => registry.authenticate({ environmentId: 'env-rotate', token: original.token })).toThrow('Invalid agent credential');
    expect(registry.authenticate({ environmentId: 'env-rotate', token: rotated.token }).environmentId).toBe('env-rotate');

    registry.revoke('env-rotate');
    expect(() => registry.authenticate({ environmentId: 'env-rotate', token: rotated.token })).toThrow('Invalid agent credential');
  });

  it('registers codex, zcode and kimi-code capabilities independently', () => {
    const harness = registryHarness();
    const registry = harness.registry();
    for (const clientType of ['codex', 'zcode', 'kimi-code'] as const) {
      const environmentId = `env-${clientType}`;
      const issued = registry.issueCredential(environmentId, {
        protocolVersion: 'teamwork.agent.v1',
        clientType,
        capabilities: [`${clientType}.custom`],
      });
      const authenticated = registry.authenticate({ environmentId, token: issued.token });
      expect(authenticated.clientType).toBe(clientType);
      expect(authenticated.capabilities).toEqual([`${clientType}.custom`]);
      expect(registry.capabilities(environmentId)).toEqual([`${clientType}.custom`]);
    }
  });
});
