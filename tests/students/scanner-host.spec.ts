import { watchScanner } from '@/scanner/host';
import { idleMs, remainingWindow } from '@/scanner/schedule';

beforeEach(() => {
  jest.useFakeTimers({ now: new Date('2026-12-24T11:00:00Z') });
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

it.each([
  ['2026-12-24T06:59:59Z', 0],
  ['2026-12-24T07:00:00Z', 13 * 3_600_000],
  ['2026-07-14T06:00:00Z', 13 * 3_600_000],
  ['2026-07-14T18:59:59Z', 1000],
  ['2026-12-24T20:00:00Z', 0],
  ['2026-07-14T19:00:00Z', 0],
])('uses Paris hours at %s', (date, ms) => {
  expect(remainingWindow('dev', new Date(date))).toBe(ms);
  expect(remainingWindow('prod', new Date(date))).toBe(Infinity);
  expect(remainingWindow('other', new Date(date))).toBe(0);
});

it.each(['dev', 'prod'])(
  'deallocates %s after ten idle minutes despite passive checks',
  async (env) => {
    const stop = jest.fn().mockResolvedValue(undefined);
    const watch = watchScanner(env, stop);
    await jest.advanceTimersByTimeAsync(idleMs - 1);
    expect(watch.available()).toBe(true);
    expect(stop).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(watch.available()).toBe(false);
    watch.close();
  },
);

it('restarts the idle interval only after the last scan completes', async () => {
  const stop = jest.fn().mockResolvedValue(undefined);
  const watch = watchScanner('dev', stop);
  await jest.advanceTimersByTimeAsync(idleMs - 1);
  const first = watch.begin();
  const second = watch.begin();
  first();
  await jest.advanceTimersByTimeAsync(8000);
  second();
  await jest.advanceTimersByTimeAsync(idleMs - 1);
  expect(stop).not.toHaveBeenCalled();
  await jest.advanceTimersByTimeAsync(1);
  expect(stop).toHaveBeenCalledTimes(1);
  watch.close();
});

it('rejects new work at closing, drains a scan and retries failed or unconfirmed stops', async () => {
  jest.setSystemTime(new Date('2026-12-24T19:59:57Z'));
  const stop = jest
    .fn()
    .mockRejectedValueOnce(new Error('private'))
    .mockResolvedValue(undefined);
  const watch = watchScanner('dev', stop);
  const finish = watch.begin();
  await jest.advanceTimersByTimeAsync(3100);
  expect(watch.available()).toBe(false);
  expect(stop).not.toHaveBeenCalled();
  finish();
  await jest.advanceTimersByTimeAsync(1);
  expect(stop).toHaveBeenCalledTimes(1);
  expect(console.error).toHaveBeenCalledWith(
    '{"event":"scanner_deallocate_failed"}',
  );
  await jest.advanceTimersByTimeAsync(120_000);
  expect(stop).toHaveBeenCalledTimes(3);
  watch.close();
});

it('shuts down at 21:00 even when less than ten minutes have elapsed', async () => {
  jest.setSystemTime(new Date('2026-07-14T18:59:59Z'));
  const stop = jest.fn().mockResolvedValue(undefined);
  const watch = watchScanner('dev', stop);
  await jest.advanceTimersByTimeAsync(1000);
  expect(stop).toHaveBeenCalledTimes(1);
  watch.close();
});
