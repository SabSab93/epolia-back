import { createConnection } from 'node:net';
import { config } from '@/config/env';
import { maxStudentDocumentSize } from '@/modules/students/verifications/student-verification-storage';

export type StudentDocumentVerdict = 'CLEAN' | 'DETECTED' | 'UNAVAILABLE';

const command = Buffer.from('zINSTREAM\0');
const endOfStream = Buffer.alloc(4);
const scanTimeoutMs = 15_000;
const maxReplyBytes = 1024;

function localClamAvPort(): number | null {
  if (
    config.nodeEnv === 'production' ||
    !/^\d+$/.test(config.clamavPort ?? '')
  ) {
    return null;
  }
  const port = Number(config.clamavPort);
  return port >= 1 && port <= 65535 ? port : null;
}

export async function scanStudentDocument(
  document: Buffer,
): Promise<StudentDocumentVerdict> {
  const port = localClamAvPort();
  if (
    port === null ||
    document.length === 0 ||
    document.length > maxStudentDocumentSize
  ) {
    return 'UNAVAILABLE';
  }

  return new Promise((resolve) => {
    const connection = createConnection({ host: '127.0.0.1', port });
    const reply = Buffer.alloc(maxReplyBytes);
    let bytes = 0;
    let finished = false;
    const deadline = setTimeout(() => finish('UNAVAILABLE'), scanTimeoutMs);

    function finish(verdict: StudentDocumentVerdict) {
      if (finished) return;
      finished = true;
      clearTimeout(deadline);
      connection.destroy();
      resolve(verdict);
    }

    connection.once('error', () => finish('UNAVAILABLE'));
    connection.once('close', () => finish('UNAVAILABLE'));
    connection.once('connect', () => {
      const size = Buffer.alloc(4);
      size.writeUInt32BE(document.length);
      connection.cork();
      connection.write(command);
      connection.write(size);
      connection.write(document);
      connection.write(endOfStream);
      connection.uncork();
    });
    connection.on('data', (chunk: Buffer) => {
      if (finished) return;
      if (bytes + chunk.length > maxReplyBytes) {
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
      const result = reply.toString('utf8', 0, terminator);
      if (result === 'stream: OK') {
        finish('CLEAN');
        return;
      }
      finish(
        /^stream: [^\r\n]+ FOUND$/.test(result) ? 'DETECTED' : 'UNAVAILABLE',
      );
    });
  });
}
