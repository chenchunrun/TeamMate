process.env.NODE_ENV = 'test';
process.env.HARBOR_PROVIDER = 'mock';
process.env.K8S_PROVIDER = 'mock';
process.env.MONITOR_PROVIDER = 'derived';
process.env.IMAGE_PUSH_PROVIDER = 'mock';
process.env.LIGHTWEIGHT_DELIVERY_MODE = 'false';
process.env.STORE_PERSISTENCE = 'false';
process.env.PLATFORM_CONFIG_PERSISTENCE = 'false';
process.env.DEPLOYMENT_GOVERNANCE_PERSIST = 'false';
process.env.STORE_DB_FILE = require('path').join(__dirname, '.runtime', 'test-teamwork.db');
process.env.API_RATE_LIMIT_MAX = '10000';
process.env.AUTH_LOGIN_RATE_LIMIT_MAX = '10000';
process.env.AUTH_REGISTER_RATE_LIMIT_MAX = '10000';
process.env.AUTH_REFRESH_RATE_LIMIT_MAX = '10000';

// The Kubernetes client is ESM-only; API tests exercise the mock provider and never call it.
jest.mock('@kubernetes/client-node', () => ({}));
