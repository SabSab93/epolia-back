import { createConnection, createServer, type Socket } from 'node:net';
import { requestPower } from './azure';
import { idleMs, remainingWindow } from './schedule';

// Runs on the scanner VM so an API restart cannot lose the shutdown timer.
export function watchScanner(
  env: string | undefined,
  stop = () => requestPower('deallocate'),
) {
  let stopping = false;
  let closed = false;
  let active = 0;
  let timer: NodeJS.Timeout;

  async function shutdown() {
    stopping = true;
    try {
      await stop();
      console.log(JSON.stringify({ event: 'scanner_deallocate_requested' }));
    } catch {
      console.error(JSON.stringify({ event: 'scanner_deallocate_failed' }));
    }
    // A 202 is only an acknowledgement. Retry if the VM is still running.
    if (!closed) timer = setTimeout(() => void shutdown(), 60_000);
  }

  function arm() {
    if (closed) return;
    clearTimeout(timer);
    timer = setTimeout(
      () => void shutdown(),
      Math.min(idleMs, remainingWindow(env)),
    );
  }
  arm();

  return {
    available: () => !closed && !stopping && remainingWindow(env) > 0,
    begin() {
      clearTimeout(timer);
      active++;
      return () => {
        if (--active === 0) arm();
      };
    },
    close() {
      closed = true;
      clearTimeout(timer);
    },
  };
}

// stunnel authenticates the API before handing off to this loopback listener.
// A passive PING must never grant another ten minutes of compute.
export function relayScanner(
  client: Socket,
  watch: ReturnType<typeof watchScanner>,
) {
  const deadline = setTimeout(() => client.destroy(), 20_000);
  client.once('close', () => clearTimeout(deadline));
  client.on('error', () => client.destroy());
  let header = Buffer.alloc(0);

  function readCommand(chunk: Buffer) {
    const end = chunk.indexOf(0);
    const length = end < 0 ? chunk.length : end;
    if (header.length + length > 9) return client.destroy();
    header = Buffer.concat([header, chunk.subarray(0, length)]);
    if (end < 0) return;
    client.off('data', readCommand);
    const command = header.toString('utf8');
    const scan = command === 'zINSTREAM';
    if (
      !watch.available() ||
      (!scan && command !== 'zPING' && command !== 'zWAKE')
    )
      return client.destroy();

    if (command !== 'zPING') client.once('close', watch.begin());
    const upstream = createConnection({ host: '127.0.0.1', port: 3310 });
    client.once('close', () => upstream.destroy());
    upstream.on('error', () => client.destroy());
    upstream.pipe(client);
    if (scan) {
      upstream.write('zINSTREAM\0');
      upstream.write(chunk.subarray(end + 1));
      client.pipe(upstream);
    } else {
      upstream.write('zPING\0');
    }
  }
  client.on('data', readCommand);
}

if (require.main === module) {
  const watch = watchScanner(process.env.DEPLOY_ENV);
  const server = createServer((client) => relayScanner(client, watch));
  server.on('error', () => {
    // Keep the shutdown timer even if the gateway cannot bind.
    console.error(JSON.stringify({ event: 'scanner_listener_failed' }));
  });
  server.listen(3311, '127.0.0.1');
}
