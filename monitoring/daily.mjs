import { readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { encode } from './collect.mjs';

const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Paris' });
const dayMs = 86400000;
function validDay(day) {
  return (
    typeof day === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(day) &&
    Number.isFinite(Date.parse(day)) &&
    new Date(day).toISOString().startsWith(day)
  );
}

// Keep the latest cumulative reading, never add overlapping windows.
export function summarize(rows) {
  const unique = new Map();
  for (const { at, app, env, key, value } of rows) {
    if (!Number.isSafeInteger(at) || at < 0) throw Error('Invalid timestamp');
    encode([{ app, env, key, value }]);
    const day = date.format(at);
    const id = [day, app, env, key].join('/');
    const previous = unique.get(id);
    if (!previous || previous.at < at)
      unique.set(id, { day, at, app, env, key, value });
    else if (previous.at === at && previous.value !== value)
      throw Error('Ambiguous observation');
  }
  return [...unique.values()].sort((a, b) => a.at - b.at);
}

export function record(path, samples, at = Date.now()) {
  const previous = existsSync(path)
    ? JSON.parse(readFileSync(path, 'utf8'))
    : [];
  const rows = summarize([...previous, ...samples.map((s) => ({ ...s, at }))]);
  const temp = path + '.' + process.pid + '.tmp';
  writeFileSync(temp, JSON.stringify(rows, null, 2) + '\n', {
    flag: 'wx',
    mode: 0o600,
  });
  renameSync(temp, path);
  return rows;
}

// A projection needs comparable readings within a single credit period.
export function forecast(first, last, end) {
  if (
    ![first?.day, last?.day, end, first?.expiry].every(validDay) ||
    first.expiry !== last.expiry ||
    end > first.expiry ||
    first.day >= last.day ||
    end < last.day ||
    ![first.remaining, last.remaining].every(
      (n) => Number.isFinite(n) && n >= 0 && n <= 100,
    ) ||
    first.remaining < last.remaining
  )
    return null;
  const days = (Date.parse(last.day) - Date.parse(first.day)) / dayMs;
  const ahead = (Date.parse(end) - Date.parse(last.day)) / dayMs;
  const perDay = (first.remaining - last.remaining) / days;
  return {
    perDay,
    remaining: Math.max(0, last.remaining - perDay * ahead),
    days,
    ahead,
  };
}
