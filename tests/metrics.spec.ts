import { createMetrics, startMetrics } from '@/metrics';

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

test('stays disabled without explicit credentials and a hosted environment', () => {
  expect(
    startMetrics({ NODE_ENV: 'production', DEPLOY_ENV: 'dev' }),
  ).toBeUndefined();
  expect(
    startMetrics({
      NODE_ENV: 'test',
      DEPLOY_ENV: 'prod',
      EPOLIA_METRICS_WRITE: 'fake',
    }),
  ).toBeUndefined();
  expect(
    startMetrics({
      NODE_ENV: 'production',
      DEPLOY_ENV: 'pp',
      EPOLIA_METRICS_WRITE: 'fake',
    }),
  ).toBeUndefined();
});

test('counts errors and gives a bounded p95 only for enough traffic', () => {
  const metrics = createMetrics();
  metrics.response(429, 1);
  expect(metrics.flush()).not.toHaveProperty('latency_ms');
  for (let i = 0; i < 18; i++) metrics.response(200, 20);
  metrics.response(403, 125);
  metrics.response(503, 7500);
  expect(metrics.flush()).toMatchObject({
    requests: 20,
    errors: 1,
    forbidden: 1,
    latency_ms: 200,
    limited: 0,
  });
  expect(metrics.flush().requests).toBe(0);
});

test('separates scan failures, detections and successful wake observations across windows', () => {
  const metrics = createMetrics();
  metrics.wake(true, 0);
  metrics.scan('DETECTED');
  metrics.scan('UNAVAILABLE');
  metrics.cleanup(3);
  expect(metrics.flush()).toMatchObject({
    scans: 2,
    detected: 1,
    scan_failed: 1,
    cleanup_overdue: 3,
    wake_requested: 1,
  });
  metrics.ready(72000);
  metrics.ready(79000);
  const next = metrics.flush();
  expect(next.startup_ms).toBe(72000);
  expect(next).not.toHaveProperty('cleanup_overdue');
  metrics.wake(true, 0);
  metrics.ready(181000);
  expect(metrics.flush()).not.toHaveProperty('startup_ms');
});

test('pushes aggregates to Grafana only, never follows redirects or retries a failed interval', async () => {
  jest.useFakeTimers();
  const post = jest
    .spyOn(global, 'fetch')
    .mockRejectedValue(new Error('private'));
  const log = jest.spyOn(console, 'warn').mockImplementation(() => {});
  const metrics = startMetrics({
    NODE_ENV: 'production',
    DEPLOY_ENV: 'dev',
    EPOLIA_METRICS_WRITE: 'fake',
  });
  metrics!.response(503, 120);
  await jest.advanceTimersByTimeAsync(61000);
  expect(post).toHaveBeenCalledTimes(1);
  const [url, options] = post.mock.calls[0];
  expect(new URL(String(url)).hostname).toBe(
    'prometheus-prod-76-prod-eu-west-8.aws-eu-west-3-0.grafana.net',
  );
  expect(options?.redirect).toBe('error');
  expect(options?.body).toMatch(/^epolia,app=back,env=dev requests=1,errors=1/);
  expect(options?.body).not.toMatch(/fake|private|http|@/);
  expect(log).toHaveBeenCalledWith('Metrics delivery failed');
});
