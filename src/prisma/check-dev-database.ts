// Compare database identities, never credentials. The allowlist must come
// from the deployment environment, independently of the connection URLs.
// Use "<project-ref>/<database>" or "local:<port>/<database>" in CI.
export function databaseTarget(value: string | undefined, migration: boolean) {
  if (!value || !URL.canParse(value)) return;
  const url = new URL(value);
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) return;
  if (!/^\/[a-zA-Z0-9_-]+$/.test(url.pathname) || url.hash) return;
  if (url.search && url.search !== '?schema=public') return;

  const port = url.port || '5432';
  if (['localhost', '127.0.0.1'].includes(url.hostname)) {
    return `local:${port}${url.pathname}`;
  }

  // Supabase's shared pooler identifies the project in the username.
  const direct = /^db\.([a-z0-9]+)\.supabase\.co$/.exec(url.hostname);
  if (direct && port === '5432') return direct[1] + url.pathname;
  if (!/^[a-z0-9-]+\.pooler\.supabase\.com$/.test(url.hostname)) return;
  if (port !== '5432' && (migration || port !== '6543')) return;
  const pooled = /^[a-zA-Z0-9_-]+\.([a-z0-9]+)$/.exec(url.username);
  if (pooled) return pooled[1] + url.pathname;
}

export function isDevDatabase(env: NodeJS.ProcessEnv): boolean {
  const dev = env.DEV_DATABASE_TARGET;
  // Supply the independent production identity once PROD is provisioned.
  const prod = env.PROD_DATABASE_TARGET;
  if (env.DEPLOY_ENV !== 'dev' || !dev) return false;
  if (prod !== undefined) {
    if (!/^(?:local:\d+|[a-z0-9]+)\/[a-zA-Z0-9_-]+$/.test(prod)) return false;
    if (prod.split('/')[0] === dev.split('/')[0]) return false;
  }
  return (
    databaseTarget(env.DATABASE_URL, false) === dev &&
    databaseTarget(env.DIRECT_URL, true) === dev
  );
}

if (require.main === module && !isDevDatabase(process.env)) {
  console.error('Migration blocked: expected an isolated DEV database.');
  process.exitCode = 1;
}
