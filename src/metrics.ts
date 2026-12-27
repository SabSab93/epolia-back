import type { RequestHandler } from 'express';

const endpoint =
  'https://prometheus-prod-76-prod-eu-west-8.aws-eu-west-3-0.grafana.net/api/v1/push/influx/write';
const bounds = [
  25, 50, 100, 200, 400, 800, 1500, 3000, 5000, 10000, 30000, 60000,
];

export function createMetrics() {
  const values = {
    requests: 0,
    errors: 0,
    limited: 0,
    forbidden: 0,
    aborted: 0,
    wake_requested: 0,
    wake_failed: 0,
    scans: 0,
    scan_failed: 0,
    detected: 0,
  };
  const buckets = Array<number>(bounds.length + 1).fill(0);
  let overdue: number | undefined;
  let wakeAt: number | undefined;
  let startupMs: number | undefined;

  function response(status: number, duration: number) {
    values.requests++;
    if (status >= 500) values.errors++;
    if (status === 429) values.limited++;
    if (status === 403) values.forbidden++;
    const index = bounds.findIndex((limit) => duration <= limit);
    buckets[index < 0 ? bounds.length : index]++;
  }

  function flush() {
    const sample: Record<string, number> = { ...values };
    if (overdue !== undefined) sample.cleanup_overdue = overdue;
    if (startupMs !== undefined) sample.startup_ms = startupMs;
    if (values.requests >= 20) {
      let rank = Math.ceil(values.requests * 0.95);
      const index = buckets.findIndex((count) => (rank -= count) <= 0);
      if (index >= 0 && index < bounds.length)
        sample.latency_ms = bounds[index];
      else sample.latency_overflow = 1;
    }
    for (const key of Object.keys(values)) values[key] = 0;
    buckets.fill(0);
    overdue = undefined;
    startupMs = undefined;
    return sample;
  }

  return {
    response,
    flush,
    aborted() {
      values.aborted++;
    },
    cleanup(count: number) {
      overdue = count;
    },
    wake(success: boolean, now: number) {
      if (!success) {
        values.wake_failed++;
        wakeAt = undefined;
        return;
      }
      values.wake_requested++;
      wakeAt = now;
    },
    ready(now: number) {
      if (wakeAt === undefined) return;
      const elapsed = now - wakeAt;
      if (elapsed >= 0 && elapsed <= 180000) startupMs = elapsed;
      wakeAt = undefined;
    },
    scan(status: 'CLEAN' | 'UNAVAILABLE' | 'DETECTED') {
      values.scans++;
      if (status === 'UNAVAILABLE') values.scan_failed++;
      if (status === 'DETECTED') values.detected++;
    },
  };
}

export function startMetrics(env: NodeJS.ProcessEnv) {
  const target = env.DEPLOY_ENV;
  const key = env.EPOLIA_METRICS_WRITE;
  if (
    env.NODE_ENV !== 'production' ||
    !key ||
    (target !== 'dev' && target !== 'prod')
  )
    return;
  const metrics = createMetrics();
  // Only push from a running process. No health probes, retries or application data.
  async function publish() {
    try {
      const sample = metrics.flush();
      if (
        !Object.values(sample).some(Boolean) &&
        sample.cleanup_overdue === undefined
      )
        return;
      const fields = Object.entries(sample)
        .map(([name, value]) => name + '=' + value)
        .join(',');
      const result = await fetch(endpoint, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
        headers: {
          'Content-Type': 'text/plain',
          Authorization:
            'Basic ' + Buffer.from('3884377:' + key).toString('base64'),
        },
        body: 'epolia,app=back,env=' + target + ' ' + fields,
      });
      if (!result.ok) throw new Error('Rejected');
    } catch {
      console.warn('Metrics delivery failed');
    }
  }
  const timer = setInterval(() => void publish(), 60000);
  timer.unref();
  return metrics;
}

export const metrics = startMetrics(process.env);

export const observeRequest: RequestHandler = (req, res, next) => {
  if (metrics && req.path !== '/api/health') {
    const start = performance.now();
    res.once('finish', () =>
      metrics.response(res.statusCode, performance.now() - start),
    );
    res.once('close', () => {
      if (!res.writableFinished) metrics.aborted();
    });
  }
  next();
};
