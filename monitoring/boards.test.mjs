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
  for (const id of ['overview', 'front', 'back', 'admin']) {
    const { panels, uid } = JSON.parse(
      readFileSync(join(cwd, id + '.json'), 'utf8'),
    );
    assert.equal(uid, 'epolia-' + id);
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
      const { expr } = panel.targets[0];
      if (id === 'overview') assert.doesNotMatch(expr, /admin/);
      else assert.ok(expr.includes('app=~"' + id + '"'));
      if (expr.includes('epolia_render_'))
        assert.ok(expr.includes('app=~"shared"'));
      if (id === 'back' && expr.includes('epolia_errors'))
        assert.match(expr, /sum_over_time/);
    }
  }
});
