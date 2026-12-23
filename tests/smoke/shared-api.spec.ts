import { checkSharedApi } from '@root/tests/smoke/shared-api';

const dev = 'https://epolia-dev.vercel.app';
const pp = 'https://candidate.example';
const api = 'https://epolia-api-dev.onrender.com/api';
const health = { status: 'ok' };
const directory = { items: [], nextCursor: null };
const catalog = [{ id: 'one' }, { id: 'two' }];

function reply(data: unknown, origin = dev) {
  return Response.json(data, {
    headers: { 'Access-Control-Allow-Origin': origin },
  });
}

function mockDev(probe = reply(health), page = reply(directory)) {
  return jest
    .spyOn(globalThis, 'fetch')
    .mockRejectedValue(new Error('Unexpected request'))
    .mockResolvedValueOnce(probe)
    .mockResolvedValueOnce(reply(health))
    .mockResolvedValueOnce(reply(catalog))
    .mockResolvedValueOnce(page);
}

describe('shared DEV API check', () => {
  afterEach(() => jest.restoreAllMocks());

  it('distinguishes a DEV check from a PP check', async () => {
    const calls = mockDev();
    await expect(checkSharedApi(['dev'])).resolves.toMatch('PP not checked');
    expect(calls).toHaveBeenCalledTimes(4);
  });

  it.each([
    [new Response(null, { status: 500 }), '/student-profiles: HTTP 500'],
    [reply({ items: [] }), 'Invalid directory response'],
  ] as const)(
    'rejects a broken directory even with a healthy catalog (%#)',
    async (page, message) => {
      mockDev(reply(health), page);
      await expect(checkSharedApi(['dev'])).rejects.toThrow(message);
    },
  );

  it('reads only the DEV API, even when testing the PP origin', async () => {
    const calls = mockDev(Response.json(health))
      .mockResolvedValueOnce(reply(health, pp))
      .mockResolvedValueOnce(reply([...catalog].reverse(), pp))
      .mockResolvedValueOnce(reply(directory, pp));
    await expect(checkSharedApi(['pp', pp])).resolves.toMatch('DEV and PP');
    const origins = ['https://unlisted.invalid', dev, dev, dev, pp, pp, pp];
    expect(calls).toHaveBeenCalledTimes(origins.length);
    calls.mock.calls.forEach(([url, opts], i) => {
      expect([
        api + '/health',
        api + '/domains',
        api + '/student-profiles',
      ]).toContain(url);
      expect(opts?.method ?? 'GET').toBe('GET');
      expect(opts?.credentials).toBe('omit');
      expect(opts?.redirect).toBe('error');
      expect(opts?.headers).toEqual({
        Origin: origins[i],
        Accept: 'application/json',
      });
    });
  });

  it.each([
    ['prod'],
    ['pp'],
    ['pp', dev],
    ['pp', '*'],
    ['pp', 'http://site.example'],
    ['pp', pp + '/path'],
    ['pp', 'https://user:pass@candidate.example'],
  ])(
    'rejects invalid arguments before calling the API (case %#)',
    async (...args) => {
      const calls = mockDev();
      await expect(checkSharedApi(args)).rejects.toThrow();
      expect(calls).not.toHaveBeenCalled();
    },
  );

  it.each(['*', 'https://unlisted.invalid'])(
    'rejects broad CORS access (%s)',
    async (origin) => {
      jest.spyOn(globalThis, 'fetch').mockResolvedValue(reply(health, origin));
      await expect(checkSharedApi(['dev'])).rejects.toThrow('Unexpected CORS');
    },
  );

  it.each([
    [reply(health), 'origin not allowed'],
    [reply([], pp), 'Empty or invalid catalog'],
    [reply([{ id: 'other' }], pp), 'Catalog mismatch'],
    [new Response(null, { status: 503 }), 'HTTP 503'],
  ] as const)(
    'rejects a failed PP read (case %#)',
    async (response, reason) => {
      mockDev()
        .mockResolvedValueOnce(reply(health, pp))
        .mockResolvedValueOnce(response)
        .mockResolvedValueOnce(reply(directory, pp));
      await expect(checkSharedApi(['pp', pp])).rejects.toThrow(reason);
    },
  );
});
