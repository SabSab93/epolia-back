import { remainingWindow } from './schedule';

const management = 'https://management.azure.com';
// Keep the DEV subscription key bound to one HTTPS destination.
const devWakeUrl = 'https://epolia-av-dev-wake.azure-api.net/scanner/wake';
const id = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const vmPath =
  /^\/subscriptions\/([^/]+)\/resourceGroups\/[\w-]+\/providers\/Microsoft\.Compute\/virtualMachines\/[\w-]+$/i;

function machine() {
  const path = process.env.CLAMAV_AZURE_VM_ID ?? '';
  const match = vmPath.exec(path);
  if (!match || !id.test(match[1])) return null;
  return management + path;
}

export function startConfigured() {
  const env = process.env;
  if (env.DEPLOY_ENV === 'dev') {
    return Boolean(
      env.CLAMAV_AZURE_WAKE_KEY?.trim() &&
      !env.CLAMAV_AZURE_VM_ID &&
      !env.CLAMAV_AZURE_TENANT_ID &&
      !env.CLAMAV_AZURE_CLIENT_ID &&
      !env.CLAMAV_AZURE_CLIENT_SECRET,
    );
  }
  return Boolean(
    env.DEPLOY_ENV === 'prod' &&
    !env.CLAMAV_AZURE_WAKE_KEY &&
    id.test(env.CLAMAV_AZURE_TENANT_ID ?? '') &&
    id.test(env.CLAMAV_AZURE_CLIENT_ID ?? '') &&
    env.CLAMAV_AZURE_CLIENT_SECRET?.trim() &&
    machine(),
  );
}

async function token(url: string, options: RequestInit) {
  const response = await fetch(url, {
    ...options,
    signal: AbortSignal.timeout(5000),
    redirect: 'error',
  });
  if (!response.ok) throw new Error('Scanner authentication failed');
  const data = (await response.json()) as { access_token?: unknown };
  if (typeof data.access_token !== 'string' || !data.access_token)
    throw new Error('Missing scanner token');
  return data.access_token;
}

export async function requestPower(action: 'start' | 'deallocate') {
  const env = process.env;
  const starting = action === 'start';
  if (starting && (!startConfigured() || !remainingWindow(env.DEPLOY_ENV)))
    throw new Error('Scanner start disabled');

  if (starting && env.DEPLOY_ENV === 'dev') {
    const response = await fetch(devWakeUrl, {
      method: 'POST',
      headers: {
        'Ocp-Apim-Subscription-Key': env.CLAMAV_AZURE_WAKE_KEY!.trim(),
      },
      signal: AbortSignal.timeout(12_000),
      redirect: 'error',
    });
    if (response.status !== 202) throw new Error('Scanner wake request failed');
    return;
  }

  // Only the VM uses its own managed identity to deallocate itself.
  const vm = machine();
  if (!vm) throw new Error('Invalid scanner VM');
  const endpoint = vm + '/' + action + '?api-version=2025-04-01';
  const accessToken = starting
    ? await token(
        'https://login.microsoftonline.com/' +
          env.CLAMAV_AZURE_TENANT_ID +
          '/oauth2/v2.0/token',
        {
          method: 'POST',
          body: new URLSearchParams({
            grant_type: 'client_credentials',
            client_id: env.CLAMAV_AZURE_CLIENT_ID!,
            client_secret: env.CLAMAV_AZURE_CLIENT_SECRET!,
            scope: management + '/.default',
          }),
        },
      )
    : await token(
        'http://169.254.169.254/metadata/identity/oauth2/token?api-version=2018-02-01&resource=' +
          encodeURIComponent(management + '/'),
        { headers: { Metadata: 'true' } },
      );

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + accessToken },
    signal: AbortSignal.timeout(7000),
    redirect: 'error',
  });
  if (response.status !== 200 && response.status !== 202)
    throw new Error('Scanner power request failed');
}
