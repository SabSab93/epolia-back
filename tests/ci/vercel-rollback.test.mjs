import { test } from 'node:test';
import assert from 'node:assert/strict';
import { destination, restoreVercel } from '../../scripts/vercel-rollback.mjs';
import { admin, front, back } from './fixtures/rollback.mjs';

for (const [repo, target] of [
  [back, 'test'],
  [back, 'prod'],
  [front, 'dev'],
  [front, 'prod'],
  [admin, 'pp'],
]) {
  test('blocks ' + repo + ' / ' + target, () =>
    assert.throws(() => destination(repo, target), /No live/),
  );
}
for (const [repo, target] of [
  [admin, 'dev'],
  [admin, 'prod'],
  [front, 'pp'],
]) {
  test('restores only a verified deployment in ' + target, async () => {
    const env = {
      GITHUB_REPOSITORY: repo,
      TARGET: target,
      VERCEL_PROJECT_ID: 'prj_example',
      VERCEL_ORG_ID: 'team_example',
      VERCEL_TOKEN: 'example',
    };
    const [name, alias] = destination(repo, target);
    const current = { tag: 'current', commit: 'new' },
      previous = { tag: 'previous', commit: 'old' };
    function deployment(release, createdAt) {
      return {
        id: 'dpl_' + createdAt,
        uid: 'dpl_' + createdAt,
        name,
        projectId: 'prj_example',
        createdAt,
        readyState: 'READY',
        target: target === 'dev' ? null : 'production',
        url: 'example.vercel.app',
        meta: {
          releaseTag: release.tag,
          [target === 'pp' ? 'commit' : 'epoliaCommit']: release.commit,
        },
      };
    }
    const active = deployment(current, 2),
      candidate = deployment(previous, 1);
    let results = [],
      writes = 0,
      changed = false,
      reads = 0;
    async function request(url, options) {
      if (typeof url === 'string') {
        assert(!options.headers);
        if (target !== 'prod')
          return Response.redirect('https://vercel.com/login');
        return url.endsWith('/session')
          ? new Response(null, { status: 401 })
          : Response.json({ status: 'ok' });
      }
      assert.equal(url.host, 'api.vercel.com');
      assert.equal(url.searchParams.get('teamId'), 'team_example');
      if (options.method === 'POST') {
        writes++;
        assert.equal(
          url.pathname,
          target === 'dev'
            ? '/v2/deployments/dpl_1/aliases'
            : '/v1/projects/prj_example/rollback/dpl_1',
        );
        assert.deepEqual(
          JSON.parse(options.body),
          target === 'dev' ? { alias } : {},
        );
        return new Response(null, { status: 204 });
      }
      if (url.pathname === '/v6/deployments')
        return Response.json({ deployments: results });
      if (url.pathname.endsWith('/dpl_1')) return Response.json(candidate);
      assert(url.pathname.endsWith('/' + alias));
      return Response.json(
        writes || (changed && ++reads === 2) ? candidate : active,
      );
    }
    const restore = () => restoreVercel(env, current, previous, request);
    await assert.rejects(restore(), /ambiguous/);
    results = [candidate, candidate];
    await assert.rejects(restore(), /ambiguous/);
    results = [candidate];
    candidate.projectId = 'another';
    await assert.rejects(restore(), /Unexpected/);
    candidate.projectId = 'prj_example';
    changed = true;
    await assert.rejects(restore(), /changed/);
    assert.equal(writes, 0);
    changed = false;
    await restore();
    assert.equal(writes, 1);
  });
}
