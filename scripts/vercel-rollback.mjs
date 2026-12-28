import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

const sites = {
  'SabSab93/epolia:dev': [
    'epolia-admin-dev',
    'epolia-admin-dev-sabristis-projects.vercel.app',
  ],
  'SabSab93/epolia:prod': ['epolia-admin', 'epolia-admin.vercel.app'],
  'SabSab93/epolia-front:pp': ['epolia-pp', 'epolia-pp.vercel.app'],
};

export function destination(repo, target) {
  const site = sites[repo + ':' + target];
  assert(site, 'No live rollback for this target');
  return site;
}

export async function restoreVercel(env, current, previous, request = fetch) {
  const [name, alias] = destination(env.GITHUB_REPOSITORY, env.TARGET);
  const preview = env.TARGET === 'dev';
  const project = env.VERCEL_PROJECT_ID;
  assert(
    /^prj_[\w-]+$/.test(project) &&
      /^team_[\w-]+$/.test(env.VERCEL_ORG_ID) &&
      env.VERCEL_TOKEN,
    'Missing Vercel access',
  );
  async function api(path, body) {
    const url = new URL('https://api.vercel.com' + path);
    url.searchParams.set('teamId', env.VERCEL_ORG_ID);
    const response = await request(url, {
      method: body ? 'POST' : 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      headers: {
        authorization: 'Bearer ' + env.VERCEL_TOKEN,
        'content-type': 'application/json',
      },
      body: body && JSON.stringify(body),
    });
    assert(
      response.ok,
      'Vercel HTTP ' +
        response.status +
        '. Verify the active domain before retrying.',
    );
    if (!body) return response.json();
  }
  const matches = (d, release) =>
    d.meta?.releaseTag === release.tag &&
    d.meta[env.TARGET === 'pp' ? 'commit' : 'epoliaCommit'] === release.commit;
  async function read(id) {
    const d = await api('/v13/deployments/' + id);
    assert(
      d.name === name &&
        d.projectId === project &&
        d.target === (preview ? null : 'production') &&
        d.readyState === 'READY' &&
        /^dpl_[\w-]+$/.test(d.id),
      'Unexpected Vercel deployment',
    );
    return d;
  }
  const active = await read(alias);
  assert(matches(active, current), 'Active deployment differs from GitHub');
  const list = await api(
    '/v6/deployments?projectId=' + project + '&state=READY&limit=100',
  );
  const candidates = list.deployments.filter((d) => matches(d, previous));
  assert(
    candidates.length === 1 && /^dpl_[\w-]+$/.test(candidates[0].uid),
    'Missing or ambiguous previous deployment',
  );
  const candidate = await read(candidates[0].uid);
  assert(
    candidate.id === candidates[0].uid &&
      matches(candidate, previous) &&
      candidate.createdAt < active.createdAt,
    'Invalid previous deployment',
  );
  async function protectedSite(host) {
    assert(/^[a-z0-9-]+\.vercel\.app$/.test(host));
    const r = await request('https://' + host + '/', {
      redirect: 'manual',
      signal: AbortSignal.timeout(10000),
    });
    assert(
      r.status === 302 &&
        new URL(r.headers.get('location')).hostname === 'vercel.com',
      'Expected Vercel protection',
    );
  }
  if (env.TARGET !== 'prod') await protectedSite(candidate.url);
  assert.equal((await read(alias)).id, active.id, 'Active deployment changed');
  if (preview)
    await api('/v2/deployments/' + candidate.id + '/aliases', { alias });
  else await api('/v1/projects/' + project + '/rollback/' + candidate.id, {});
  for (let i = 0; i < 10; i++) {
    const d = await read(alias);
    if (d.id === candidate.id && matches(d, previous)) {
      if (env.TARGET !== 'prod') return protectedSite(alias);
      const get = (path) =>
        request('https://' + alias + path, {
          redirect: 'error',
          signal: AbortSignal.timeout(10000),
        });
      const health = await get('/api/health');
      if (
        health.ok &&
        (await health.json()).status === 'ok' &&
        (await get('/api/admin/session')).status === 401
      )
        return;
    }
    assert(
      d.id === active.id || d.id === candidate.id,
      'Unexpected active version after switch',
    );
    await delay(3000);
  }
  assert.fail(
    'Switch requested. Verify the active domain and health manually.',
  );
}
