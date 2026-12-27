import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

test('private dashboards isolate applications, shared quotas and hourly totals', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'epolia-boards-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  execFileSync(
    process.execPath,
    [fileURLToPath(new URL('./boards.mjs', import.meta.url))],
    { cwd },
  );
  for (const id of [
    'overview',
    'budget',
    'front',
    'back',
    'admin',
    'admin-prod',
  ]) {
    const { panels, uid } = JSON.parse(
      readFileSync(join(cwd, id + '.json'), 'utf8'),
    );
    assert.equal(uid, 'epolia-' + id);
    const graphs = panels.filter((p) => p.type === 'timeseries');
    if (['back', 'budget'].includes(id)) assert.equal(graphs.length, 0);
    else {
      assert.equal(graphs.length, 2);
      const scope = id.startsWith('admin')
        ? 'app="admin",env="' + (id === 'admin' ? 'dev' : 'prod') + '"'
        : 'app="front",env="pp"';
      for (const graph of graphs)
        for (const t of graph.targets) {
          assert(t.expr.includes(scope));
          assert(t.range && !t.instant);
          assert.equal(t.interval, '5m');
          assert.doesNotMatch(t.expr, /vector|sum_over_time/);
        }
      assert(graphs[1].targets.some((t) => t.expr.includes('http_5xx')));
    }
    const occupied = new Set();
    for (const panel of panels) {
      const { x, y, h, w } = panel.gridPos;
      for (let i = x; i < x + w; i++)
        for (let j = y; j < y + h; j++) {
          const cell = i + ',' + j;
          assert.ok(!occupied.has(cell));
          occupied.add(cell);
        }
      if (panel.type === 'text') continue;
      assert.ok(panel.description);
      assert.ok(panel.targets.length);
      for (const { expr } of panel.targets) {
        if (!id.startsWith('admin')) assert.doesNotMatch(expr, /app="admin"/);
        else assert(expr.includes('app="admin"'));
        if (expr.includes('epolia_vercel_transfer_percent'))
          assert(expr.includes('app="shared"'));
        assert.doesNotMatch(
          expr,
          /window_count|window_status|epolia_available/,
        );
      }
    }
  }
});
