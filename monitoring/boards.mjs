import { writeFileSync } from 'node:fs';

const datasource = { type: 'prometheus', uid: 'grafanacloud-prom' };
const measures = {
  pipeline_success: [
    'Dernière livraison GitHub',
    'Résultat du dernier workflow terminé par environnement. Une livraison bloquée ne prouve pas une panne.',
  ],
  wake_requested: [
    'Réveils demandés en 1 h',
    'Demandes acceptées par Azure. Une acceptation ne confirme pas le démarrage.',
  ],
  wake_failed: [
    'Réveils refusés en 1 h',
    'Vérifier la passerelle Azure et les droits de démarrage.',
  ],
  startup_ms: [
    'Délai de réveil observé en ms',
    'Temps entre la demande acceptée et le prochain contrôle réussi de l’application, dans les trois minutes.',
  ],
  cleanup_overdue: [
    'Suppressions en retard',
    'Si le nombre est positif, contrôler le traitement de suppression et les droits du stockage.',
  ],
  render_hours_percent: [
    'Heures Render en %',
    'Quota partagé du compte Render, à vérifier dans le portail.',
  ],
  render_transfer_percent: [
    'Transferts Render en %',
    'Quota partagé de trafic sortant Render.',
  ],
  vercel_transfer_percent: [
    'Transferts Vercel en %',
    'Total partagé du compte Vercel sur 30 jours, autres projets compris.',
  ],
  forbidden: [
    'Accès refusés en 1 h',
    'Réponses HTTP 403. Rechercher une hausse inhabituelle, sans exporter les identités.',
  ],
  detected: [
    'Fichiers refusés en 1 h',
    'Détections antivirus, sans information sur les fichiers concernés.',
  ],

  requests: [
    'Requêtes en 1 h',
    'Nombre de requêtes reçues par Vercel, robots et redirections compris. Ne pas additionner des fenêtres qui se chevauchent.',
  ],
  redirects: [
    'Redirections en 1 h',
    'Réponses 3xx. En PP, vérifier la protection Vercel avant de conclure à un problème de connexion.',
  ],
  errors: [
    'Erreurs serveur en 1 h',
    'Réponses 5xx. Consulter les erreurs du dernier déploiement si ce nombre augmente.',
  ],
  limited: [
    'Limites atteintes en 1 h',
    'Réponses 429. Vérifier les rafales de trafic et les limites du service.',
  ],
  denied: [
    'Refus du pare-feu en 1 h',
    'Décisions deny de Vercel. Un refus seul ne prouve pas une intrusion.',
  ],
  project_healthy: [
    'État du projet Supabase',
    'État du projet donné par Supabase. Vérifier le portail en cas de dégradation. La connexion applicative reste à confirmer.',
  ],
  azure_remaining_percent: [
    'Crédit Azure restant en %',
    'Solde commun Azure Education. Sous 30 %, vérifier la VM et les disques. Sous 10 %, prévenir les devs.',
  ],
  azure_cost_eur: [
    'Dépenses Azure du mois en €',
    'Coût mensuel étudiant imputé sur le crédit. Ne pas additionner ces relevés cumulés.',
  ],
  storage_percent: [
    'Stockage utilisé en %',
    'Valeur arrondie du portail Supabase, rapportée au quota de l’organisation. Zéro peut masquer de petits volumes. Vérifier à 70 %, intervenir à 90 %. Ne supprimer aucun document automatiquement.',
  ],
  db_percent: [
    'Base utilisée en %',
    'Espace PostgreSQL rapporté à la limite du projet. Vérifier à 70 %, intervenir à 90 %.',
  ],
  scan_failed: [
    'Échecs antivirus en 1 h',
    'Échecs techniques des analyses. Une VM en veille est normale.',
  ],
  latency_ms: [
    'Temps de réponse p95 en ms',
    'Borne supérieure du p95 par minute dès 20 requêtes. Au-delà de 60 s, la mesure est hors plage.',
  ],
  available: [
    'API · réponses sans erreur serveur en % sur 5 min',
    'Part des réponses HTTP hors 5xx, y compris les refus 4xx. Sans réponse observée, la disponibilité reste inconnue. Une panne totale sans trafic reçu exige une vérification chez Render.',
  ],
  vm_running: [
    'Dernier état de la VM antivirus',
    'Relevé manuel Azure. Une VM en veille est normale. Si elle reste active, vérifier les analyses et le délai d’arrêt avant toute action.',
  ],
};
const boards = {
  overview: [
    'Epolia',
    'front|back',
    'Synthèse du parcours étudiant. La PP et la DEV partagent le Back DEV. Les quotas communs couvrent aussi les autres projets des comptes.',
    [
      'requests',
      'errors',
      'available',
      'project_healthy',
      'storage_percent',
      'azure_remaining_percent',
      'render_hours_percent',
      'render_transfer_percent',
      'vercel_transfer_percent',
    ],
  ],
  front: [
    'Epolia Front',
    'front',
    'Vercel PP uniquement. Les requêtes incluent la protection du site. La DEV de Mélissa et la PROD restent à raccorder.',
    ['requests', 'redirects', 'errors', 'limited', 'denied', 'latency_ms'],
  ],
  back: [
    'Epolia Back',
    'back',
    'Supabase DEV sert également la PP. Crédit Azure et quotas relevés manuellement. API et antivirus en attente de raccordement. La veille de l’antivirus ne constitue pas une panne.',
    [
      'project_healthy',
      'available',
      'db_percent',
      'storage_percent',
      'scan_failed',
      'vm_running',
      'azure_cost_eur',
      'requests',
      'errors',
      'latency_ms',
      'wake_requested',
      'startup_ms',
      'wake_failed',
      'cleanup_overdue',
      'detected',
      'forbidden',
    ],
  ],
  admin: [
    'Epolia Admin',
    'admin',
    'Vercel et Supabase. La DEV et la PROD utilisent des projets distincts. Aucune donnée étudiante.',
    [
      'project_healthy',
      'requests',
      'errors',
      'limited',
      'denied',
      'db_percent',
    ],
  ],
};
for (const [id, [title, app, description, keys]] of Object.entries(boards)) {
  if (id !== 'overview') keys.push('pipeline_success');
  const timestamps = [];
  const panels = [
    {
      id: 1,
      type: 'text',
      gridPos: { x: 0, y: 0, w: 24, h: 4 },
      options: {
        mode: 'markdown',
        content:
          '**' +
          description +
          '**\n\nDernière mesure sur la période choisie. Les totaux Back couvrent uniquement les minutes reçues sur la dernière heure. Les quotas sont manuels. Survoler le titre pour les consignes. Une mesure absente ne vaut jamais zéro.',
      },
    },
  ];
  for (const [index, key] of [...keys, 'date'].entries()) {
    const date = key === 'date';
    const shared = [
      'render_hours_percent',
      'render_transfer_percent',
      'vercel_transfer_percent',
    ].includes(key);
    const hourly = [
      'errors',
      'requests',
      'scan_failed',
      'wake_requested',
      'wake_failed',
      'detected',
      'forbidden',
    ].includes(key);
    const scope = shared
      ? 'shared'
      : id === 'overview'
        ? ['requests', 'errors'].includes(key)
          ? 'front'
          : 'back'
        : app;
    const [label, help] = date
      ? [
          'Derniers relevés par source',
          'Heure de réception à Paris. Les données de portail peuvent être arrondies ou publiées avec retard.',
        ]
      : measures[key];
    const query = 'epolia_' + key + '{app=~"' + scope + '"}';
    let expr =
      hourly && id === 'back'
        ? 'sum_over_time(' + query + '[1h])'
        : 'last_over_time(' + query + '[$__range])';
    if (key === 'available') {
      const total = 'sum_over_time(epolia_requests{app=~"back"}[5m])';
      const errors = 'sum_over_time(epolia_errors{app=~"back"}[5m])';
      expr = '100 * (1 - ' + errors + ' / (' + total + ' > 0))';
    }
    const source = {
      vm_running: 'Azure VM',
      requests: id === 'back' ? 'API' : 'Vercel',
      project_healthy: 'Supabase',
      db_percent: 'PostgreSQL',
      storage_percent: 'Fichiers',
      azure_remaining_percent: 'Azure',
      azure_cost_eur: 'Azure',
      render_hours_percent: 'Render calcul',
      render_transfer_percent: 'Render transfert',
      vercel_transfer_percent: 'Vercel transfert',
      pipeline_success: 'GitHub',
    }[key];
    if (source)
      timestamps.push({
        refId: String.fromCharCode(65 + timestamps.length),
        expr: 'max_over_time(timestamp(' + query + ')[${__range}:1m]) * 1000',
        instant: true,
        range: false,
        datasource,
        legendFormat: source + (shared ? ' · partagé' : ' · {{env}}'),
      });
    const quota = key.endsWith('_percent');
    const credit = key === 'azure_remaining_percent';
    const mappings =
      key === 'vm_running'
        ? [
            {
              type: 'value',
              options: {
                0: { text: 'Arrêtée et libérée', color: 'blue' },
                1: { text: 'En marche', color: 'blue' },
              },
            },
          ]
        : key === 'project_healthy'
          ? [
              {
                type: 'value',
                options: {
                  0: { text: 'Dégradé', color: 'red' },
                  1: { text: 'Sain', color: 'green' },
                },
              },
            ]
          : key === 'pipeline_success'
            ? [
                {
                  type: 'value',
                  options: {
                    0: { text: 'Échec', color: 'red' },
                    1: { text: 'Réussie', color: 'green' },
                  },
                },
              ]
            : [];
    panels.push({
      id: index + 2,
      type: 'stat',
      title: label,
      description: help,
      datasource,
      gridPos: {
        x: date ? 0 : (index % 3) * 8,
        y: 4 + (date ? Math.ceil(index / 3) : Math.floor(index / 3)) * 6,
        w: date ? 24 : 8,
        h: 6,
      },
      targets: date
        ? timestamps
        : [
            {
              refId: 'A',
              expr,
              instant: true,
              range: false,
              datasource,
              legendFormat: shared ? 'Compte partagé' : '{{app}} · {{env}}',
            },
          ],
      options: {
        textMode: 'value_and_name',
        graphMode: 'none',
        colorMode: 'value',
        reduceOptions: { calcs: ['lastNotNull'], fields: '', values: false },
      },
      fieldConfig: {
        defaults: {
          noValue: 'Non mesuré',
          unit: date ? 'dateTimeAsLocal' : 'none',
          color: quota
            ? { mode: 'thresholds' }
            : { mode: 'fixed', fixedColor: 'blue' },
          ...(quota
            ? {
                thresholds: {
                  mode: 'absolute',
                  steps: [
                    { value: null, color: credit ? 'red' : 'green' },
                    { value: credit ? 10.01 : 70, color: 'orange' },
                    {
                      value: credit ? 30.01 : 90,
                      color: credit ? 'green' : 'red',
                    },
                  ],
                },
              }
            : {}),
          mappings,
        },
        overrides: [],
      },
    });
  }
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
        refresh: '',
        panels,
      },
      null,
      2,
    ),
  );
}
