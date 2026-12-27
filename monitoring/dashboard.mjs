import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const quotas = {
  azureCredit: ['Azure', 'Crédit utilisé', 'USD'],
  renderHours: ['Render', 'Calcul', 'h'],
  renderTransfer: ['Render', 'Transfert', 'Go'],
  database: ['Supabase', 'Base', 'Mo'],
  storage: ['Supabase', 'Fichiers', 'Mo'],
  vercelTransfer: ['Vercel', 'Transfert', 'Go'],
};

export function quotaLevel(used, limit) {
  if (![used, limit].every(Number.isFinite) || used < 0 || limit <= 0) return;
  const ratio = used / limit;
  return ratio >= 0.9 ? '90 %' : ratio >= 0.7 ? '70 %' : 'OK';
}

export function report(rows) {
  const unique = new Map();
  for (const { day, env, metric, used, limit } of rows) {
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
      typeof day !== 'string' ||
      new Date(day).toISOString().slice(0, 10) !== day ||
      !['DEV', 'PP', 'PROD'].includes(env) ||
      typeof metric !== 'string' ||
      !Object.hasOwn(quotas, metric)
    )
      throw Error('Invalid reading');
    const [service, name, unit] = quotas[metric];
    const target = env === 'PP' && service !== 'Vercel' ? 'DEV' : env;
    const key = [day, target, metric].join('/');
    const status = quotaLevel(used, limit);
    const row = [
      day,
      target,
      service,
      name,
      unit,
      status ? used : '—',
      status ? limit : '—',
      status ? Math.max(0, limit - used).toFixed(2) : '—',
      status ?? 'Indisponible',
    ].join(',');
    if (unique.has(key) && unique.get(key) !== row)
      throw Error('Conflicting readings for a shared service');
    unique.set(key, row);
  }
  return (
    [
      'Date,Environnement,Source,Indicateur,Unité,Utilisé,Limite,Restant,Seuil',
      ...[...unique.values()].sort().reverse(),
    ].join('\n') + '\n'
  );
}

// Grafana TestData embeds the CSV in the dashboard. Never include the raw input.
export function dashboard(rows) {
  const datasource = {
    type: 'grafana-testdata-datasource',
    uid: '${DS_TESTDATA}',
  };
  return {
    __inputs: [
      {
        name: 'DS_TESTDATA',
        label: 'TestData',
        type: 'datasource',
        pluginId: datasource.type,
        pluginName: 'TestData',
      },
    ],
    id: null,
    uid: null,
    title: 'Epolia · Relevés manuels des quotas',
    tags: ['epolia', 'manuel'],
    timezone: 'Europe/Paris',
    schemaVersion: 39,
    version: 1,
    refresh: '',
    panels: [
      {
        id: 1,
        title: 'Quotas par jour · relevés manuels',
        type: 'table',
        description:
          'Le dernier relevé figure en premier. Les lignes ne sont pas cumulables. Une valeur inconnue ne vaut pas zéro. Aucune alerte automatique.',
        gridPos: { x: 0, y: 0, w: 24, h: 14 },
        datasource,
        targets: [
          {
            refId: 'A',
            scenarioId: 'csv_content',
            csvContent: report(rows),
            datasource,
          },
        ],
      },
    ],
  };
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const result = dashboard(JSON.parse(readFileSync(process.argv[2], 'utf8')));
  if (process.argv[2].endsWith('readings.example.json'))
    result.title = 'Epolia · Simulation de quotas fictifs';
  console.log(JSON.stringify(result, null, 2));
}
