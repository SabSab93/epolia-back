import { EventEmitter } from 'node:events';
import { createConnection, type Socket } from 'node:net';
import { connect as connectTls, type TLSSocket } from 'node:tls';
import { config } from '@/config/env';
import { scanStudentDocument } from '@/modules/students/verifications/student-verification-antivirus';

jest.mock('node:tls', () => ({ connect: jest.fn() }));
jest.mock('node:net', () => ({ createConnection: jest.fn() }));

class FakeConnection extends EventEmitter {
  cork = jest.fn();
  uncork = jest.fn();
  write = jest.fn((_buffer: Buffer, done?: () => void) => {
    done?.();
    return true;
  });
  destroy = jest.fn();
}

const sample = Buffer.from('Fichier fictif');
let connection: FakeConnection;

beforeEach(() => {
  connection = new FakeConnection();
  for (const field of [
    'clamavHost',
    'clamavCa',
    'clamavCert',
    'clamavKey',
  ] as const) {
    jest.replaceProperty(config, field, '');
  }
  jest
    .mocked(connectTls)
    .mockReset()
    .mockReturnValue(connection as unknown as TLSSocket);
  jest.replaceProperty(config, 'clamavPort', '3310');
  jest
    .mocked(createConnection)
    .mockClear()
    .mockReturnValue(connection as unknown as Socket);
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

it('streams a document to localhost and accepts a complete favorable reply', async () => {
  const result = scanStudentDocument(sample);
  expect(createConnection).toHaveBeenCalledWith({
    host: '127.0.0.1',
    port: 3310,
  });
  connection.emit('connect');
  const frames = connection.write.mock.calls.map(([buffer]) => buffer);
  expect(frames[0]).toEqual(Buffer.from('zINSTREAM\0'));
  expect(frames[1].readUInt32BE()).toBe(sample.length);
  expect(frames[2]).toBe(sample);
  expect(frames[3]).toEqual(Buffer.alloc(4));
  connection.emit('data', Buffer.from('stream: O'));
  connection.emit('data', Buffer.from('K\0'));
  await expect(result).resolves.toBe('CLEAN');
  expect(connection.destroy).toHaveBeenCalledTimes(1);
});

it.each([
  ['stream: Test-Signature FOUND\0', 'DETECTED'],
  ['stream: Heuristics.Encrypted.PDF FOUND\0', 'DETECTED'],
  ['stream: Heuristics.Limits.Exceeded.MaxScanSize FOUND\0', 'DETECTED'],
  ['INSTREAM size limit exceeded. ERROR\0', 'UNAVAILABLE'],
  ['stream: OK\0unexpected data', 'UNAVAILABLE'],
  ['x'.repeat(1025), 'UNAVAILABLE'],
])('maps %s to %s', async (reply, verdict) => {
  const result = scanStudentDocument(sample);
  connection.emit('connect');
  connection.emit('data', Buffer.from(reply));
  await expect(result).resolves.toBe(verdict);
});

it('rejects a verdict before the last write completes', async () => {
  connection.write.mockReturnValue(true);
  const verdict = scanStudentDocument(sample);
  connection.emit('connect');
  connection.emit('data', Buffer.from('stream: OK\0'));
  await expect(verdict).resolves.toBe('UNAVAILABLE');
});

it('treats a truncated response or a lost connection as unavailable', async () => {
  const result = scanStudentDocument(sample);
  connection.emit('connect');
  connection.emit('data', Buffer.from('stream: OK'));
  connection.emit('close');
  await expect(result).resolves.toBe('UNAVAILABLE');
});

it('treats a timed-out connection as unavailable', async () => {
  jest.useFakeTimers();
  const result = scanStudentDocument(sample);
  jest.runAllTimers();
  await expect(result).resolves.toBe('UNAVAILABLE');
  expect(connection.destroy).toHaveBeenCalledTimes(1);
});

it('keeps the scanner disabled without valid local configuration', async () => {
  config.clamavPort = '';
  await expect(scanStudentDocument(sample)).resolves.toBe('UNAVAILABLE');
  expect(createConnection).not.toHaveBeenCalled();
});

describe('hosted scanner', () => {
  beforeEach(() => {
    jest.replaceProperty(config, 'nodeEnv', 'production');
    config.clamavHost = 'scanner.internal';
    config.clamavCa = 'test-ca';
    config.clamavCert = 'test-cert';
    config.clamavKey = 'test-key';
  });

  it('only writes to the authenticated TLS connection', async () => {
    const verdict = scanStudentDocument(sample);
    expect(connectTls).toHaveBeenCalledWith({
      host: 'scanner.internal',
      servername: 'scanner.internal',
      port: 3310,
      ca: 'test-ca',
      cert: 'test-cert',
      key: 'test-key',
      rejectUnauthorized: true,
      minVersion: 'TLSv1.2',
    });
    connection.emit('connect');
    expect(connection.write).not.toHaveBeenCalled();
    connection.emit('secureConnect');
    expect(connection.write.mock.calls[2][0]).toBe(sample);
    connection.emit('data', Buffer.from('stream: OK\0'));
    await expect(verdict).resolves.toBe('CLEAN');
    expect(createConnection).not.toHaveBeenCalled();
  });

  it.each([
    'clamavHost',
    'clamavCa',
    'clamavCert',
    'clamavKey',
    'clamavPort',
  ] as const)('blocks an incomplete connection without %s', async (field) => {
    config[field] = '';
    await expect(scanStudentDocument(sample)).resolves.toBe('UNAVAILABLE');
    expect(connectTls).not.toHaveBeenCalled();
    expect(createConnection).not.toHaveBeenCalled();
  });

  it('does not open a local socket in production', async () => {
    config.clamavHost =
      config.clamavCa =
      config.clamavCert =
      config.clamavKey =
        '';
    await expect(scanStudentDocument(sample)).resolves.toBe('UNAVAILABLE');
    expect(createConnection).not.toHaveBeenCalled();
  });

  it('fails closed on an invalid client key or failed handshake', async () => {
    jest.mocked(connectTls).mockImplementationOnce(() => {
      throw new Error('Invalid key');
    });
    await expect(scanStudentDocument(sample)).resolves.toBe('UNAVAILABLE');
    const verdict = scanStudentDocument(sample);
    connection.emit('error', new Error('TLS failure'));
    await expect(verdict).resolves.toBe('UNAVAILABLE');
    expect(connection.write).not.toHaveBeenCalled();
    expect(createConnection).not.toHaveBeenCalled();
  });
});
