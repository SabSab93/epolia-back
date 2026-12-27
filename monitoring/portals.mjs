import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { record, forecast } from './daily.mjs';
import { encode, send } from './collect.mjs';

const indicators = {
  vm_running: 'Azure Compute',
  azure_remaining_percent: 'Azure Education',
  azure_cost_eur: 'Azure Education',
  db_percent: 'Supabase',
  storage_percent: 'Supabase',
  render_hours_percent: 'Render',
  render_transfer_percent: 'Render',
  vercel_transfer_percent: 'Vercel',
};
export function normalize(rows) {
  const values = rows.map(({ app, env, key, used, limit }) => {
    if (!Object.hasOwn(indicators, key) || !Number.isFinite(used) || used < 0)
      throw Error('Invalid reading');
    const direct = key === 'azure_cost_eur' || key === 'vm_running';
    if (!direct && (!Number.isFinite(limit) || limit <= 0))
      throw Error('Missing quota');
    if (key === 'azure_remaining_percent' && used > limit)
      throw Error('Invalid credit');
    return { app, env, key, value: direct ? used : (100 * used) / limit };
  });
  encode(values);
  if (
    new Set(values.map((v) => [v.app, v.env, v.key].join('/'))).size !==
    values.length
  )
    throw Error('Duplicate reading');
  return values;
}

if (import.meta.main) {
  const [input, archive, expiry, end, mode] = process.argv.slice(2);
  if (!archive || resolve(input) === resolve(archive))
    throw Error('Supply separate reading and archive paths');
  if (
    ![expiry, end].every(
      (d) =>
        /^\d{4}-\d{2}-\d{2}$/.test(d) &&
        Number.isFinite(Date.parse(d)) &&
        new Date(d).toISOString().startsWith(d),
    )
  )
    throw Error('Invalid dates');
  if (mode && (mode !== '--send' || input.endsWith('.example.json')))
    throw Error('Only real readings can be sent');
  const samples = normalize(JSON.parse(readFileSync(input, 'utf8')));
  const history = record(archive, samples);
  console.table(samples.map((s) => ({ ...s, source: indicators[s.key] })));
  const credits = history.filter(
    (r) =>
      r.key === 'azure_remaining_percent' &&
      r.day <= expiry &&
      r.day >=
        new Date(Date.parse(expiry) - 365 * 86400000)
          .toISOString()
          .slice(0, 10),
  );
  const point = (r) => ({ day: r?.day, remaining: r?.value, expiry });
  const projection = forecast(
    point(credits.at(-2)),
    point(credits.at(-1)),
    end,
  );
  console.log('Projected credit (%)', projection ?? 'Unavailable');
  if (mode === '--send') await send(samples);
}
