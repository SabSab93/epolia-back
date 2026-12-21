import { readFile, writeFile } from 'node:fs/promises';

// Use the same public data as the onboarding directory. Never send a user's search.
const source =
  'https://geo.api.gouv.fr/communes?fields=nom,code,codeDepartement,centre&format=json';
const input = process.argv[2];
const cities = input
  ? JSON.parse(await readFile(input, 'utf8'))
  : await fetch(source).then((response) => {
      if (!response.ok) throw new Error('French city directory unavailable');
      return response.json();
    });

const departments = new Map();
const centers = new Map();
for (const { nom: name, codeDepartement: code, centre: center } of cities) {
  if (
    typeof name !== 'string' ||
    !name.trim() ||
    !/^(?:\d{2,3}|2[AB])$/.test(code)
  )
    throw new Error('Invalid city record');
  if (!departments.has(code)) departments.set(code, new Set());
  departments.get(code).add(name);
  const [longitude, latitude] = center?.coordinates ?? [];
  if (
    center?.type !== 'Point' ||
    !Number.isFinite(longitude) ||
    !Number.isFinite(latitude) ||
    Math.abs(longitude) > 180 ||
    Math.abs(latitude) > 90
  )
    throw new Error('Invalid city center');
  // Count every municipality, including repeated names within a department.
  centers.set(name, centers.has(name) ? null : [longitude, latitude]);
}
if (departments.size < 100) throw new Error('Incomplete directory');

// One line per department keeps future updates reviewable.
const entries = [...departments.keys()]
  .sort()
  .map(
    (code) =>
      '  ' +
      JSON.stringify(code) +
      ': ' +
      JSON.stringify([...departments.get(code)].sort()),
  );
await writeFile(
  new URL('../src/modules/students/french-cities.json', import.meta.url),
  '{\n' + entries.join(',\n') + '\n}\n',
);

// Keep the two snapshots in sync. The map only receives unambiguous names.
const rows = [...centers.keys()]
  .sort()
  .filter((name) => centers.get(name))
  .map((name) => JSON.stringify([name, ...centers.get(name)]));
await writeFile(
  new URL(
    '../src/modules/students/directory/city-centers.json',
    import.meta.url,
  ),
  '[\n' + rows.join(',\n') + '\n]\n',
);
