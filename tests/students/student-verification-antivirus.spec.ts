import { EventEmitter } from 'node:events';
import { createConnection, type Socket } from 'node:net';
import { config } from '@/config/env';
import { scanStudentDocument } from '@/modules/students/verifications/student-verification-antivirus';

jest.mock('node:net', () => ({ createConnection: jest.fn() }));

class FakeConnection extends EventEmitter {
  cork = jest.fn();
  uncork = jest.fn();
  write = jest.fn<boolean, [Buffer]>().mockReturnValue(true);
  destroy = jest.fn();
}

const sample = Buffer.from('Fichier fictif');
let connection: FakeConnection;

beforeEach(() => {
  connection = new FakeConnection();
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

it('treats a truncated response or a lost connection as unavailable', async () => {
  const result = scanStudentDocument(sample);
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
