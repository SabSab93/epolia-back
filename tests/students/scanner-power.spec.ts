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
const wake = 'https://epolia-av-dev-wake.azure-api.net/scanner/wake';
const probes = jest.mocked(pingScanner);

function useProductionCredentials() {
  delete process.env.CLAMAV_AZURE_WAKE_KEY;
  Object.assign(process.env, {
    DEPLOY_ENV: 'prod',
    CLAMAV_AZURE_TENANT_ID: guid,
    CLAMAV_AZURE_CLIENT_ID: guid,
    CLAMAV_AZURE_CLIENT_SECRET: 'test-only',
    CLAMAV_AZURE_VM_ID: vm,
  });
}

beforeEach(() => {
  jest.useFakeTimers({ now: new Date('2026-12-24T11:00:00Z') });
  jest.replaceProperty(process, 'env', {
    NODE_ENV: 'test',
    DEPLOY_ENV: 'dev',
    CLAMAV_AZURE_WAKE_KEY: 'test-wake-key',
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
      url === wake || String(url).startsWith(arm)
        ? new Response(null, { status: 202 })
        : Response.json({ access_token: 'test-only' }),
    );
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

it('waits for a hosted scanner even when automatic wake is not configured', async () => {
  delete process.env.CLAMAV_AZURE_WAKE_KEY;
  jest.replaceProperty(config, 'nodeEnv', 'production');
  await expect(prepareScanner(true)).rejects.toMatchObject({
    status: 503,
    code: 'STUDENT_DOCUMENT_SCAN_UNAVAILABLE',
  });
  probes.mockResolvedValueOnce(true);
  await expect(prepareScanner(false)).resolves.toBe('ready');
  expect(probes.mock.calls).toEqual([[false], [false]]);
  expect(fetch).not.toHaveBeenCalled();
});

it('keeps the existing local upload path without a cloud wake request', async () => {
  delete process.env.CLAMAV_AZURE_WAKE_KEY;
  jest.replaceProperty(config, 'nodeEnv', 'development');
  await expect(prepareScanner(true)).resolves.toBe('ready');
  expect(probes).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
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
  await expect(prepareScanner(true)).rejects.toMatchObject({ status: 503 });
  useProductionCredentials();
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

it('rejects mixed credentials and never retries DEV via an app registration', async () => {
  useProductionCredentials();
  process.env.CLAMAV_AZURE_WAKE_KEY = 'test-wake-key';
  await expect(requestPower('start')).rejects.toThrow('start disabled');
  process.env.DEPLOY_ENV = 'dev';
  await expect(requestPower('start')).rejects.toThrow('start disabled');
  delete process.env.CLAMAV_AZURE_WAKE_KEY;
  await expect(requestPower('start')).rejects.toThrow('start disabled');
  expect(fetch).not.toHaveBeenCalled();
});

it('does not request a wake if DEV closes during the scanner probe', async () => {
  jest.setSystemTime(new Date('2026-12-24T19:59:59Z'));
  probes.mockImplementationOnce(async () => {
    jest.setSystemTime(new Date('2026-12-24T20:00:00Z'));
    return false;
  });
  await expect(prepareScanner(true)).rejects.toMatchObject({
    code: 'STUDENT_DOCUMENT_CLOSED',
  });
  expect(fetch).not.toHaveBeenCalled();
});

it('refuses a blank gateway key before contacting the scanner', async () => {
  process.env.CLAMAV_AZURE_WAKE_KEY = '   ';
  await expect(prepareScanner(true)).rejects.toMatchObject({ status: 503 });
  expect(probes).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

it.each([200, 302, 400, 401, 403, 429, 503])(
  'only accepts the DEV gateway acknowledgement, refusing HTTP %i',
  async (status) => {
    jest
      .mocked(fetch)
      .mockResolvedValueOnce(new Response('private', { status }));
    await expect(requestPower('start')).rejects.toThrow('wake request failed');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(console.error).not.toHaveBeenCalled();
  },
);

it('coalesces cold starts, waits for ClamAV and safely throttles failed starts', async () => {
  const outputs = await Promise.all([
    prepareScanner(true),
    prepareScanner(true),
  ]);
  expect(outputs).toEqual(['starting', 'starting']);
  await expect(prepareScanner(true)).resolves.toBe('starting');
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledWith(wake, {
    method: 'POST',
    headers: { 'Ocp-Apim-Subscription-Key': 'test-wake-key' },
    redirect: 'error',
    signal: expect.any(AbortSignal),
  });
  probes.mockResolvedValueOnce(true);
  await expect(prepareScanner(false)).resolves.toBe('ready');
  await jest.advanceTimersByTimeAsync(180_000);
  jest
    .mocked(fetch)
    .mockResolvedValueOnce(new Response('confidential', { status: 403 }));
  await expect(prepareScanner(true)).rejects.toMatchObject({ status: 503 });
  await expect(prepareScanner(true)).rejects.toMatchObject({ status: 503 });
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(console.error).toHaveBeenCalledWith(
    '{"event":"scanner_start_failed"}',
  );
  await jest.advanceTimersByTimeAsync(30_000);
  await expect(prepareScanner(true)).resolves.toBe('starting');
  expect(fetch).toHaveBeenCalledTimes(3);
});

it('keeps the existing PROD simulation independent of the DEV gateway at night', async () => {
  jest.setSystemTime(new Date('2026-12-24T20:00:00Z'));
  await expect(requestPower('start')).rejects.toThrow('start disabled');
  expect(fetch).not.toHaveBeenCalled();
  useProductionCredentials();
  await requestPower('start');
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
});

it('requests deallocation through the VM identity without the API credentials', async () => {
  delete process.env.CLAMAV_AZURE_WAKE_KEY;
  process.env.CLAMAV_AZURE_VM_ID = vm;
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
