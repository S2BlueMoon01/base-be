import autocannon from 'autocannon';

const baseUrl = (process.env.LOAD_BASE_URL ?? 'http://localhost:3000').replace(/\/+$/, '');
const duration = Number(process.env.LOAD_DURATION_SEC ?? '15');
const connections = Number(process.env.LOAD_CONNECTIONS ?? '20');
const email = process.env.LOAD_EMAIL;
const password = process.env.LOAD_PASSWORD;

if (
  !Number.isFinite(duration) ||
  duration <= 0 ||
  !Number.isFinite(connections) ||
  connections <= 0
) {
  console.error('LOAD_DURATION_SEC and LOAD_CONNECTIONS must be positive numbers');
  process.exit(1);
}

function runScenario(options) {
  return new Promise((resolve, reject) => {
    autocannon({ connections, duration, ...options }, (error, result) => {
      if (error) {
        reject(error);
      } else {
        resolve(result);
      }
    });
  });
}

async function fetchToken() {
  if (!email || !password) {
    return undefined;
  }
  const response = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  if (!response.ok) {
    throw new Error(`Login failed with status ${response.status}`);
  }
  const payload = await response.json();
  const token = payload?.data?.accessToken;
  if (typeof token !== 'string') {
    throw new Error('Login response did not contain an access token');
  }
  return token;
}

const scenarios = [{ name: 'health', options: { url: `${baseUrl}/health`, method: 'GET' } }];
const token = await fetchToken();

if (email && password) {
  scenarios.push({
    name: 'auth:login',
    options: {
      url: `${baseUrl}/api/v1/auth/login`,
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password }),
    },
  });
}

if (token) {
  scenarios.push({
    name: 'users:list',
    options: {
      url: `${baseUrl}/api/v1/users`,
      method: 'GET',
      headers: { authorization: `Bearer ${token}` },
    },
  });
}

const failures = [];
for (const scenario of scenarios) {
  const result = await runScenario(scenario.options);
  const summary = {
    scenario: scenario.name,
    requestsPerSec: Math.round(result.requests.average),
    latencyP99Ms: result.latency.p99,
    non2xx: result.non2xx,
    errors: result.errors,
    timeouts: result.timeouts,
  };
  console.log(JSON.stringify(summary));
  if (result.non2xx > 0 || result.errors > 0 || result.timeouts > 0) {
    failures.push(summary);
  }
}

if (failures.length > 0) {
  console.error(
    'Load test finished with failures. Rate limit responses count as non-2xx; raise RATE_LIMIT_MAX and RATE_LIMIT_AUTH_MAX for the target environment.',
  );
  process.exit(1);
}
