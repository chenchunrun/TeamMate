import express from 'express';
import request from 'supertest';
import { app } from '../index';
import { trustProxySetting } from '../services/securityConfig';
import { loopbackServer } from './loopbackServer';

// Which `X-Forwarded-For` to believe decides every limit that counts per
// address. An API reached directly must count by the connection's address,
// which a caller cannot choose; only a proxy the operator names is believed.

const testServer = loopbackServer(app);

const probe = express();
probe.get('/', (req, res) => {
  res.json({ ip: req.ip });
});
const probeServer = loopbackServer(probe);

describe('trust proxy', () => {
  // The deployment's .env sits next to the tests and may name a proxy the
  // operator trusts; this file checks the no-proxy behavior, so it must not
  // inherit that setting.
  const originalTrust = app.get('trust proxy');
  beforeAll(() => {
    app.set('trust proxy', false);
  });
  afterAll(() => {
    app.set('trust proxy', originalTrust);
  });

  // The share limiter answers 429 after sixty requests from one address.
  it('limits by the connection even when the caller names other addresses', async () => {
    let last = 0;
    for (let attempt = 1; attempt <= 65; attempt += 1) {
      const response = await request(testServer)
        .get('/api/access/public-share/exchange')
        .set('X-Forwarded-For', `203.0.113.${attempt}`)
        .query({ token: 'not-a-token' })
        .send();
      last = response.status;
      if (last === 429) break;
    }

    expect(last).toBe(429);
  });

  it.each([
    { value: undefined, setting: false, ip: '127.0.0.1' },
    { value: '  ', setting: false, ip: '127.0.0.1' },
    { value: '1', setting: 1, ip: '10.0.0.9' },
    { value: 'loopback', setting: 'loopback', ip: '10.0.0.9' },
  ])('TRUST_PROXY "$value" trusts $setting and sees the caller as $ip', async ({ value, setting, ip }) => {
    expect(trustProxySetting(value)).toBe(setting);
    probe.set('trust proxy', setting);

    const response = await request(probeServer).get('/').set('X-Forwarded-For', '10.0.0.9').send();

    expect(response.body.ip).toBe(ip);
  });

  it('lets a page on another origin send the idempotency key of a delivery', async () => {
    const response = await request(testServer)
      .options('/api/deliveries')
      .set('Origin', 'http://localhost:5173')
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'content-type, idempotency-key')
      .send();

    expect(response.status).toBe(204);
    expect(response.headers['access-control-allow-headers']).toEqual(expect.stringContaining('Idempotency-Key'));
  });
});
