import { Router } from 'express';
import { AppError } from '@/errors/app-error';

export const mapTilesRouter = Router();
const source = 'https://tiles.openfreemap.org/planet';
const options = () => ({
  headers: { 'User-Agent': 'Epolia-Directory/1.0' },
  redirect: 'error' as const,
  signal: AbortSignal.timeout(6000),
});

// The provider publishes a rotating dataset id. Only use that path segment.
async function readDataset() {
  const response = await fetch(source, options());
  if (!response.ok) throw new Error('Tile manifest unavailable');
  const manifest = (await response.json()) as { tiles?: string[] };
  const match = manifest.tiles?.[0]?.match(
    /^https:\/\/tiles\.openfreemap\.org\/planet\/([a-zA-Z0-9_-]+)\/\{z\}\/\{x\}\/\{y\}\.pbf$/,
  );
  if (!match) throw new Error('Invalid map dataset');
  return match[1];
}

let dataset: Promise<string> | undefined;
let expires = 0;
function currentDataset() {
  if (!dataset || Date.now() >= expires) {
    expires = Date.now() + 3600000;
    dataset = readDataset().catch((error) => {
      dataset = undefined;
      throw error;
    });
  }
  return dataset;
}

mapTilesRouter.get('/:z/:x/:y.pbf', async (request, response) => {
  const { z, x, y } = request.params;
  if (
    ![z, x, y].every((part) => /^(0|[1-9]\d{0,4})$/.test(part)) ||
    Number(z) > 14 ||
    Number(x) >= 2 ** Number(z) ||
    Number(y) >= 2 ** Number(z)
  )
    throw new AppError(400, 'VALIDATION_ERROR', 'Invalid tile coordinates');

  try {
    const id = await currentDataset();
    const tile = await fetch(
      source + '/' + id + '/' + z + '/' + x + '/' + y + '.pbf',
      options(),
    );
    if (tile.status === 204) return response.status(204).end();
    if (
      !tile.ok ||
      tile.headers.get('content-type')?.split(';')[0] !==
        'application/vnd.mapbox-vector-tile'
    ) {
      if (tile.status === 404) dataset = undefined;
      throw new Error('Tile unavailable');
    }
    const bytes = Buffer.from(await tile.arrayBuffer());
    response
      .set('Cache-Control', 'public, max-age=86400')
      .type('application/vnd.mapbox-vector-tile')
      .send(bytes);
  } catch {
    throw new AppError(503, 'MAP_UNAVAILABLE', 'Map unavailable');
  }
});
