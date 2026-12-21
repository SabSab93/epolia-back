import request from 'supertest';
import app from '@/app';

const source = 'https://tiles.openfreemap.org/planet';
const path = '/api/map-tiles/12/2113/1470.pbf';
const manifest = (host: string) =>
  Response.json({ tiles: [host + '/release_1/{z}/{x}/{y}.pbf'] });

describe('Map tiles', () => {
  afterEach(() => jest.restoreAllMocks());
  it.each(['15/1/1', '2/4/2', '1/0/2', '0/0/-1', 't/3/4', '12/01/3'])(
    'rejects invalid coordinates %s without contacting the provider',
    async (coordinates) => {
      const fetchMock = jest
        .spyOn(globalThis, 'fetch')
        .mockRejectedValue(new Error('Unexpected request'));
      await request(app)
        .get('/api/map-tiles/' + coordinates + '.pbf')
        .expect(400);
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );
  it('keeps the upstream fixed, forwards no user data and recovers after failure', async () => {
    const fetchMock = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(manifest('https://example.com'))
      .mockResolvedValueOnce(manifest(source))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(
        new Response('<html></html>', {
          headers: { 'Content-Type': 'text/html' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(new Uint8Array([26, 2, 1, 1]), {
          headers: { 'Content-Type': 'application/vnd.mapbox-vector-tile' },
        }),
      );
    await request(app).get(path).expect(503);
    await request(app).get(path).expect(503);
    await request(app).get(path).expect(503);
    const result = await request(app)
      .get(path + '?q=photo')
      .set('Cookie', 'test=1')
      .set('Authorization', 'Bearer test')
      .set('X-Forwarded-For', '192.0.2.1')
      .expect('Cache-Control', 'public, max-age=86400')
      .expect('Content-Type', /vector-tile/)
      .expect(200);
    expect(result.headers).not.toHaveProperty('ratelimit-policy');
    expect(result.headers).not.toHaveProperty('ratelimit');
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      source,
      source,
      source + '/release_1/12/2113/1470.pbf',
      source + '/release_1/12/2113/1470.pbf',
      source + '/release_1/12/2113/1470.pbf',
    ]);
    for (const [, init] of fetchMock.mock.calls) {
      expect(init?.headers).toEqual({ 'User-Agent': 'Epolia-Directory/1.0' });
      expect(init?.redirect).toBe('error');
    }
  });
});
