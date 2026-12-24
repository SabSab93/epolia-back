import { createConnection } from 'node:net';
import { connect as connectTls } from 'node:tls';
import { config } from '@/config/env';
import { maxStudentDocumentSize } from '@/modules/students/verifications/student-verification-storage';

export type StudentDocumentVerdict = 'CLEAN' | 'DETECTED' | 'UNAVAILABLE';

const command = Buffer.from('zINSTREAM\0');
const endOfStream = Buffer.alloc(4);
const scanTimeoutMs = 15_000;
const maxReplyBytes = 1024;

function openScanner() {
  const {
    clamavHost: host,
    clamavCa: ca,
    clamavCert: cert,
    clamavKey: key,
  } = config;
  const port = Number(config.clamavPort);
  if (!/^\d+$/.test(config.clamavPort ?? '') || port < 1 || port > 65535)
    return null;

  // A hosted API must authenticate both sides before sending any bytes.
  // Never downgrade an incomplete or broken TLS connection to plain TCP.
  if (host || ca || cert || key) {
    if (!host || !ca || !cert || !key) return null;
    return {
      socket: connectTls({
        host,
        port,
        servername: host,
        ca,
        cert,
        key,
        minVersion: 'TLSv1.2',
        rejectUnauthorized: true,
      }),
      ready: 'secureConnect',
    };
  }
  if (config.nodeEnv === 'production') return null;
  return {
    socket: createConnection({ host: '127.0.0.1', port }),
    ready: 'connect',
  };
}

export async function scanStudentDocument(
  document: Buffer,
): Promise<StudentDocumentVerdict> {
  if (document.length === 0 || document.length > maxStudentDocumentSize) {
    return 'UNAVAILABLE';
  }
  const result = await exchange(document);
  if (result === 'stream: OK') return 'CLEAN';
  return /^stream: [^\r\n]+ FOUND$/.test(result) ? 'DETECTED' : 'UNAVAILABLE';
}

export async function pingScanner(activity: boolean) {
  return (await exchange(activity ? 'zWAKE\0' : 'zPING\0')) === 'PONG';
}

async function exchange(document: Buffer | string): Promise<string> {
  let scanner: ReturnType<typeof openScanner>;
  try {
    scanner = openScanner();
  } catch {
    // Invalid TLS material can fail synchronously. Do not log its contents.
    return 'UNAVAILABLE';
  }
  if (!scanner) return 'UNAVAILABLE';
  const { socket: connection, ready } = scanner;
  return new Promise((resolve) => {
    const reply = Buffer.alloc(maxReplyBytes);
    let bytes = 0;
    let finished = false;
    let sent = false;
    const deadline = setTimeout(
      () => finish('UNAVAILABLE'),
      typeof document === 'string' ? 2000 : scanTimeoutMs,
    );

    function finish(verdict: string) {
      if (finished) return;
      finished = true;
      clearTimeout(deadline);
      connection.destroy();
      resolve(verdict);
    }

    connection.once('error', () => finish('UNAVAILABLE'));
    connection.once('close', () => finish('UNAVAILABLE'));
    connection.once(ready, () => {
      if (finished) return;
      if (typeof document === 'string') {
        connection.write(document, (error) => {
          if (error) return finish('UNAVAILABLE');
          sent = true;
        });
        return;
      }
      const size = Buffer.alloc(4);
      size.writeUInt32BE(document.length);
      connection.cork();
      connection.write(command);
      connection.write(size);
      connection.write(document);
      connection.write(endOfStream, (error) => {
        if (error) return finish('UNAVAILABLE');
        sent = true;
      });
      connection.uncork();
    });
    connection.on('data', (chunk: Buffer) => {
      if (finished) return;
      if (!sent || bytes + chunk.length > maxReplyBytes) {
        finish('UNAVAILABLE');
        return;
      }
      chunk.copy(reply, bytes);
      bytes += chunk.length;
      const terminator = reply.subarray(0, bytes).indexOf(0);
      if (terminator === -1) return;
      if (terminator !== bytes - 1) {
        finish('UNAVAILABLE');
        return;
      }
      finish(reply.toString('utf8', 0, terminator));
    });
  });
}
