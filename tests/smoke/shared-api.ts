import assert from 'node:assert/strict';

// Public test endpoints recorded in Front #86. Never contact a caller-supplied host.
const devApi = 'https://epolia-api-dev.onrender.com';
const devOrigin = 'https://epolia-dev.vercel.app';
const unrelatedOrigin = 'https://unlisted.invalid';

async function read(
  path: '/health' | '/domains' | '/student-profiles',
  origin: string,
) {
  const response = await fetch(devApi + '/api' + path, {
    headers: { Origin: origin, Accept: 'application/json' },
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(90_000),
  });
  assert(response.status === 200, `${path}: HTTP ${response.status}`);
  const allowed = response.headers.get('access-control-allow-origin');
  if (origin === unrelatedOrigin) {
    // A single configured origin can be returned even for a different caller.
    assert(allowed !== '*' && allowed !== origin, 'Unexpected CORS access');
  } else {
    assert(allowed === origin, `${path}: origin not allowed for ${origin}`);
  }
  const body: unknown = await response.json();
  return body;
}

// Ask the browser's preflight question without sending a credential or a POST.
async function checkPreflight(origin: string) {
  const response = await fetch(devApi + '/api/student-specialty-suggestions', {
    method: 'OPTIONS',
    headers: {
      Origin: origin,
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'authorization,content-type',
    },
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(90_000),
  });
  const allowed = response.headers.get('access-control-allow-origin');
  if (origin === unrelatedOrigin) {
    assert(
      allowed !== '*' && allowed !== origin,
      'Unexpected CORS preflight access',
    );
    return;
  }
  const methods = response.headers
    .get('access-control-allow-methods')
    ?.split(',')
    .map((value) => value.trim());
  const headers = response.headers
    .get('access-control-allow-headers')
    ?.toLowerCase()
    .split(',')
    .map((value) => value.trim());
  assert(
    response.ok &&
      allowed === origin &&
      methods?.includes('POST') &&
      headers?.includes('authorization') &&
      headers.includes('content-type'),
    'CORS preflight denied for ' + origin,
  );
}

async function checkOrigin(origin: string) {
  const health = await read('/health', origin);
  assert(
    health &&
      typeof health === 'object' &&
      'status' in health &&
      health.status === 'ok',
    'Invalid health response',
  );
  const domains = await read('/domains', origin);
  assert(Array.isArray(domains) && domains.length, 'Empty or invalid catalog');
  const page = await read('/student-profiles', origin);
  assert(
    page &&
      typeof page === 'object' &&
      'items' in page &&
      Array.isArray(page.items) &&
      'nextCursor' in page &&
      (page.nextCursor === null || typeof page.nextCursor === 'string'),
    'Invalid directory response',
  );
  await checkPreflight(origin);
  return domains
    .map((domain) => {
      const id: unknown = domain?.id;
      assert(typeof id === 'string' && id, 'Invalid domain');
      return id;
    })
    .sort();
}

export async function checkSharedApi(args: string[]) {
  const [target, origin] = args;
  if (target === 'pp') {
    assert(
      args.length === 2 &&
        URL.canParse(origin) &&
        origin.startsWith('https://') &&
        new URL(origin).origin === origin &&
        !origin.includes('*') &&
        ![devOrigin, devApi, unrelatedOrigin].includes(origin),
      'PP requires a distinct HTTPS site origin',
    );
  } else {
    assert(
      target === 'dev' && args.length === 1,
      'Expected dev or pp <origin>',
    );
  }

  await read('/health', unrelatedOrigin);
  await checkPreflight(unrelatedOrigin);
  const dev = await checkOrigin(devOrigin);
  if (target === 'dev')
    return `DEV OK (${dev.length} domains). PP not checked.`;
  const pp = await checkOrigin(origin);
  assert.deepEqual(dev, pp, 'Catalog mismatch between DEV and PP');
  return `DEV and PP origins OK (${dev.length} domains).`;
}

if (require.main === module) {
  checkSharedApi(process.argv.slice(2))
    .then((result) => console.log(result))
    .catch((error: unknown) => {
      // Do not log request details, user input or response bodies.
      console.error(
        error instanceof assert.AssertionError
          ? error.message
          : 'API check failed',
      );
      process.exitCode = 1;
    });
}
