import { writeFileSync } from 'node:fs';

const datasource = { type: 'prometheus', uid: 'grafanacloud-prom' };
const boards = [
  [
    'overview',
    'Vue générale',
    'front',
    'pp',
    'Le Front PP utilise le Back DEV. Le trafic concerne la PP. La santé Supabase ne confirme pas celle du parcours étudiant.',
  ],
  [
    'budget',
    'Budget et quotas',
    'shared',
    'all',
    'Relevés manuels. Les quotas partagés incluent les autres projets du compte. Vérifier les dates.',
  ],
  [
    'front',
    'Epolia Front PP',
    'front',
    'pp',
    'La protection Vercel peut provoquer des redirections. Les alertes PP sont réservées aux recettes déclarées.',
  ],
  [
    'back',
    'Epolia Back DEV',
    'back',
    'dev',
    'Le Back DEV sert aussi la PP. La veille de la VM est normale. Les données Render attendent le raccordement.',
  ],
  [
    'admin',
    'Epolia Admin DEV',
    'admin',
    'dev',
    'Interface et serveur Admin DEV sur Vercel. Les alertes sont désactivées en DEV.',
  ],
  [
    'admin-prod',
    'Epolia Admin PROD',
    'admin',
    'prod',
    'Interface et serveur Admin PROD sur Vercel. Contrôler les erreurs 5xx répétées.',
  ],
];
const links = {
  overview: ['front', 'back', 'budget'],
  front: ['overview', 'back', 'budget'],
  back: ['overview', 'front', 'budget'],
  budget: ['overview', 'back'],
  admin: ['admin-prod'],
  'admin-prod': ['admin'],
};

for (const [id, title, app, env, description] of boards) {
  const panels = [
    {
      id: 1,
      type: 'text',
      gridPos: { x: 0, y: 0, w: 24, h: 4 },
      options: {
        mode: 'markdown',
        content:
          description +
          '\n\nLes fenêtres manquantes restent vides. Les relevés des portails sont ponctuels.',
      },
    },
  ];
  const times = [];
  const series = (key, a = app, e = env) =>
    'epolia_' + key + '{app="' + a + '",env="' + e + '"}';
  function manual(name, key, a, e) {
    const s = series(key, a, e);
    times.push([
      name,
      'max_over_time(timestamp(' + s + ')[${__range}:5m])*1000',
    ]);
    return [name, 'last_over_time(' + s + '[$__range])'];
  }
  const bottom = () =>
    Math.max(...panels.map((p) => p.gridPos.y + p.gridPos.h));
  function add(
    type,
    title,
    description,
    queries,
    grid,
    defaults = {},
    opts = {},
  ) {
    const [x, y, w, h] = grid;
    const instant = type !== 'timeseries';
    panels.push({
      id: panels.length + 1,
      type,
      title,
      description,
      datasource,
      gridPos: { x, y, w, h },
      targets: queries.map(([legendFormat, expr], i) => ({
        refId: String.fromCharCode(65 + i),
        legendFormat,
        expr,
        instant,
        range: !instant,
        datasource,
        ...(!instant ? { interval: '5m' } : {}),
      })),
      fieldConfig: { defaults, overrides: [] },
      options: opts,
    });
  }
  function gauge(queries, y) {
    add(
      'bargauge',
      'Part du quota consommée',
      'Contrôler à 70 %, intervenir à 90 %. Le stockage des fichiers peut être arrondi à zéro.',
      queries,
      [0, y, 24, 8],
      {
        min: 0,
        max: 100,
        unit: 'percent',
        decimals: 2,
        color: { mode: 'thresholds' },
        thresholds: {
          mode: 'absolute',
          steps: [
            { value: null, color: 'green' },
            { value: 70, color: 'orange' },
            { value: 90, color: 'red' },
          ],
        },
      },
      {
        orientation: 'horizontal',
        displayMode: 'gradient',
        showUnfilled: true,
        reduceOptions: { values: false, calcs: ['lastNotNull'], fields: '' },
      },
    );
  }
  function state(key, label, off, on) {
    add(
      'stat',
      label,
      'Dernier relevé ponctuel du portail. Vérifier sa date.',
      [manual(label, key, 'back', 'dev')],
      [key === 'vm_running' ? 12 : 0, bottomState, 12, 5],
      {
        mappings: [
          {
            type: 'value',
            options: {
              0: { text: off, color: key === 'vm_running' ? 'blue' : 'red' },
              1: { text: on, color: 'green' },
            },
          },
        ],
      },
    );
  }
  if (app === 'front' || app === 'admin') {
    const latest = (key) => 'last_over_time(' + series(key) + '[15m])';
    const graph = (key, label) => [
      label,
      'last_over_time(' + series(key) + '[5m])',
    ];
    add(
      'timeseries',
      (app === 'front' ? 'Front PP' : 'Admin ' + env.toUpperCase()) +
        ' · trafic par tranche de 5 min',
      'Les requêtes incluent les redirections. Un intervalle vide indique une collecte manquante. Les heures du graphique sont celles des relevés.',
      [
        graph('http_requests', 'Requêtes'),
        graph('http_redirects', 'Redirections 3xx'),
      ],
      [0, 4, 16, 9],
      {
        min: 0,
        decimals: 0,
        custom: {
          drawStyle: 'bars',
          fillOpacity: 65,
          spanNulls: false,
          showPoints: 'always',
        },
      },
      {
        legend: { displayMode: 'list', placement: 'bottom', showLegend: true },
        tooltip: { mode: 'multi' },
      },
    );
    add(
      'stat',
      'Dernière tranche',
      'Si le relevé a plus de quinze minutes, vérifier GitHub Actions.',
      [
        ['Requêtes', latest('http_requests')],
        ['4xx', latest('http_4xx')],
        ['5xx', latest('http_5xx')],
      ],
      [16, 4, 8, 9],
      { decimals: 0, noValue: 'Collecte à vérifier' },
      {
        textMode: 'value_and_name',
        orientation: 'vertical',
        graphMode: 'none',
        colorMode: 'none',
      },
    );
    add(
      'timeseries',
      'Erreurs et limitations par tranche de 5 min',
      'Les 4xx incluent les refus et les limites 429. Les 5xx indiquent une erreur serveur. Vérifier la dernière livraison et le volume de trafic.',
      [
        graph('http_5xx', 'Serveur 5xx'),
        graph('http_4xx', 'Client 4xx'),
        graph('http_429', 'Dont limites 429'),
      ],
      [0, 13, 24, 8],
      {
        min: 0,
        decimals: 0,
        custom: { showPoints: 'always', spanNulls: false },
      },
      {
        legend: { displayMode: 'list', placement: 'bottom', showLegend: true },
        tooltip: { mode: 'multi' },
      },
    );
    times.push([
      'Fin de fenêtre Vercel',
      'last_over_time(' + series('http_window_end') + '[$__range])*1000',
    ]);
  }
  if (id === 'budget') {
    const credit = manual(
      'Crédit Azure',
      'azure_remaining_percent',
      'back',
      'dev',
    );
    gauge(
      [
        ['Azure utilisé', '100 - ' + credit[1]],
        manual('Transfert Vercel', 'vercel_transfer_percent'),
        manual('Base DEV', 'db_percent', 'back', 'dev'),
        manual('Fichiers', 'storage_percent', 'back', 'dev'),
      ],
      4,
    );
    add(
      'stat',
      'Crédit Azure restant',
      'Solde du compte étudiant.',
      [credit],
      [0, 12, 12, 5],
      { unit: 'percent', decimals: 2 },
    );
    add(
      'stat',
      'Azure ce mois',
      'Coût imputé sur le crédit étudiant.',
      [manual('Coût Azure', 'azure_cost_eur', 'back', 'dev')],
      [12, 12, 12, 5],
      { unit: 'currencyEUR', decimals: 2 },
    );
  }
  if (id === 'back')
    gauge(
      [
        manual('Base PostgreSQL', 'db_percent'),
        manual('Fichiers', 'storage_percent'),
      ],
      bottom(),
    );
  if (app === 'admin') gauge([manual('Base Admin', 'db_percent')], bottom());
  const bottomState = bottom();
  if (id === 'back' || id === 'overview') {
    state('project_healthy', 'Back DEV · Supabase', 'Dégradé', 'Sain');
    state('vm_running', 'Antivirus Azure', 'Arrêtée et libérée', 'En marche');
  }
  add(
    'stat',
    'Derniers relevés · heure de Paris',
    'Heure de fin pour Vercel, heure d’import pour les autres sources.',
    times,
    [0, bottom(), 24, 7],
    { unit: 'dateTimeAsLocal' },
    {
      textMode: 'value_and_name',
      graphMode: 'none',
      colorMode: 'none',
      reduceOptions: { values: false, calcs: ['lastNotNull'], fields: '' },
    },
  );
  const navigation = links[id].map((to) => ({
    type: 'link',
    title: boards.find(([name]) => name === to)[1],
    url: '/d/epolia-' + to,
    keepTime: true,
    targetBlank: false,
  }));
  writeFileSync(
    id + '.json',
    JSON.stringify(
      {
        title,
        uid: 'epolia-' + id,
        description,
        schemaVersion: 39,
        time: { from: 'now-24h', to: 'now' },
        timezone: 'Europe/Paris',
        refresh: '5m',
        panels,
        links: navigation,
      },
      null,
      2,
    ),
  );
}
