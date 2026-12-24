import { config } from '@/config/env';
import { requestPower } from '@/scanner/azure';
import {
  pingScanner,
  scanStudentDocument,
} from '@/modules/students/verifications/student-verification-antivirus';
import { prepareScanner } from '@/modules/students/verifications/student-verification-scanner';
import { checkStudentUploads } from '@/modules/students/verifications/student-verification-readiness';

jest.mock('@/modules/students/verifications/student-verification-antivirus');
jest.mock('@/modules/students/verifications/student-verification-storage');

const guid = '00000000-0000-0000-0000-000000000001';
const vm =
  '/subscriptions/' +
  guid +
  '/resourceGroups/test/providers/Microsoft.Compute/virtualMachines/scanner-test';
const arm = 'https://management.azure.com' + vm;
const probes = jest.mocked(pingScanner);

beforeEach(() => {
  jest.useFakeTimers({ now: new Date('2026-12-24T11:00:00Z') });
  jest.replaceProperty(process, 'env', {
    ...process.env,
    DEPLOY_ENV: 'dev',
    CLAMAV_AZURE_TENANT_ID: guid,
    CLAMAV_AZURE_CLIENT_ID: guid,
    CLAMAV_AZURE_CLIENT_SECRET: 'test-only',
    CLAMAV_AZURE_VM_ID: vm,
  });
  for (const field of [
    'clamavHost',
    'clamavCert',
    'clamavKey',
    'clamavCa',
  ] as const) {
    jest.replaceProperty(config, field, 'test');
  }
  jest.replaceProperty(config, 'clamavPort', '443');
  probes.mockReset().mockResolvedValue(false);
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async (url) =>
      String(url).startsWith(arm)
        ? new Response(null, { status: 202 })
        : Response.json({ access_token: 'test-only' }),
    );
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

it('never wakes or sends a scan during API startup or polling', async () => {
  await expect(checkStudentUploads()).resolves.toBe(false);
  await expect(prepareScanner(false)).resolves.toBe('starting');
  expect(probes.mock.calls).toEqual([[false], [false]]);
  expect(scanStudentDocument).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

it('rejects off-hours, unknown targets, partial credentials and malformed VM paths before networking', async () => {
  jest.setSystemTime(new Date('2026-12-24T20:00:00Z'));
  await expect(prepareScanner(true)).rejects.toMatchObject({
    code: 'STUDENT_DOCUMENT_CLOSED',
  });
  process.env.DEPLOY_ENV = 'pp';
  await expect(prepareScanner(true)).rejects.toMatchObject({ status: 503 });
  process.env.DEPLOY_ENV = 'prod';
  process.env.CLAMAV_AZURE_VM_ID = vm + '/other?query';
  await expect(prepareScanner(true)).rejects.toMatchObject({ status: 503 });
  process.env.CLAMAV_AZURE_VM_ID = vm;
  config.clamavCa = '';
  await expect(prepareScanner(true)).rejects.toMatchObject({ status: 503 });
  config.clamavCa = 'test';
  delete process.env.CLAMAV_AZURE_CLIENT_SECRET;
  await expect(prepareScanner(true)).rejects.toMatchObject({ status: 503 });
  expect(probes).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

it('coalesces cold starts, waits for ClamAV and safely throttles failed starts', async () => {
  const outputs = await Promise.all([
    prepareScanner(true),
    prepareScanner(true),
  ]);
  expect(outputs).toEqual(['starting', 'starting']);
  await expect(prepareScanner(true)).resolves.toBe('starting');
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch).toHaveBeenNthCalledWith(
    1,
    'https://login.microsoftonline.com/' + guid + '/oauth2/v2.0/token',
    expect.objectContaining({ method: 'POST', redirect: 'error' }),
  );
  expect(fetch).toHaveBeenNthCalledWith(
    2,
    arm + '/start?api-version=2025-04-01',
    expect.objectContaining({
      method: 'POST',
      headers: { Authorization: 'Bearer test-only' },
      redirect: 'error',
    }),
  );
  probes.mockResolvedValueOnce(true);
  await expect(prepareScanner(false)).resolves.toBe('ready');
  await jest.advanceTimersByTimeAsync(180_000);
  jest
    .mocked(fetch)
    .mockResolvedValueOnce(new Response('confidential', { status: 403 }));
  await expect(prepareScanner(true)).rejects.toMatchObject({ status: 503 });
  await expect(prepareScanner(true)).rejects.toMatchObject({ status: 503 });
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(console.error).toHaveBeenCalledWith(
    '{"event":"scanner_start_failed"}',
  );
  await jest.advanceTimersByTimeAsync(30_000);
  await expect(prepareScanner(true)).resolves.toBe('starting');
  expect(fetch).toHaveBeenCalledTimes(5);
});

it('allows PROD at night and refuses a late DEV start after token acquisition', async () => {
  jest.setSystemTime(new Date('2026-12-24T19:59:59Z'));
  jest.mocked(fetch).mockImplementationOnce(async () => {
    jest.setSystemTime(new Date('2026-12-24T20:00:00Z'));
    return Response.json({ access_token: 'test' });
  });
  await expect(requestPower('start')).rejects.toThrow('window closed');
  expect(fetch).toHaveBeenCalledTimes(1);
  process.env.DEPLOY_ENV = 'prod';
  await requestPower('start');
  expect(fetch).toHaveBeenCalledTimes(3);
});

it('requests deallocation through the VM identity without the API credentials', async () => {
  delete process.env.CLAMAV_AZURE_CLIENT_SECRET;
  await requestPower('deallocate');
  expect(fetch).toHaveBeenNthCalledWith(
    1,
    expect.stringContaining(
      'http://169.254.169.254/metadata/identity/oauth2/token?',
    ),
    expect.objectContaining({
      headers: { Metadata: 'true' },
      redirect: 'error',
    }),
  );
  expect(fetch).toHaveBeenNthCalledWith(
    2,
    arm + '/deallocate?api-version=2025-04-01',
    expect.objectContaining({ method: 'POST', redirect: 'error' }),
  );
});
