import { quotaLevel } from './dashboard.mjs';

const services = ['Render', 'Vercel', 'Supabase', 'Azure', 'ClamAV'];
const actions = {
  quota: 'Vérifier le quota dans le portail.',
  incident: 'Consulter le dernier échec technique.',
  retention: 'Contrôler la file de suppression.',
  running: 'Vérifier si une analyse est en cours avant de désallouer la VM.',
};

function evaluate(event) {
  if (event.kind === 'quota') {
    return quotaLevel(event.used, event.limit);
  }
  if (event.kind === 'running') {
    if (event.state === 'sleep') return 'OK';
    if (event.state !== 'running' || !Number.isFinite(event.idleMinutes))
      return;
    if (typeof event.scanning !== 'boolean') return;
    return !event.scanning && event.idleMinutes > 10
      ? 'Arrêt à vérifier'
      : 'OK';
  }
  if (event.state === 'failed') return 'Incident';
  if (event.state === 'healthy') return 'OK';
}

// The history tracks confirmed messages only. This is a mock of the expected
// behavior, not a notification transport or a live Grafana rule.
export function rehearsal() {
  const delivered = new Map();
  return (event, reachable = true) => {
    const { service, kind } = event;
    if (!services.includes(service) || !Object.hasOwn(actions, kind)) return;
    const env = event.env === 'PP' && service !== 'Vercel' ? 'DEV' : event.env;
    if (!['DEV', 'PROD', 'PP'].includes(env)) return;
    const level = evaluate(event);
    const resource = event.resource ?? 'default';
    if (
      ![
        'default',
        'database',
        'storage',
        'hours',
        'transfer',
        'credit',
        'admin',
        'front',
      ].includes(resource)
    )
      return;
    const group = [
      env,
      service,
      kind,
      ...(resource === 'default' ? [] : [resource]),
    ].join(' · ');
    const previous = delivered.get(group) ?? 'OK';
    const dashboard =
      resource === 'admin'
        ? 'epolia-admin'
        : service === 'Vercel'
          ? 'epolia-front'
          : 'epolia-back';
    const link =
      'https://tinyvan3468.grafana.net/d/' + dashboard + '/' + dashboard;
    if (!level || level === previous) return;
    if (previous === '90 %' && level === '70 %') {
      delivered.set(group, level);
      return;
    }
    if (!reachable) return 'Échec de livraison simulé';
    delivered.set(group, level);
    return (
      group +
      ' · ' +
      (level === 'OK' ? 'Retour à la normale' : level + ' · ' + actions[kind]) +
      ' · ' +
      link
    );
  };
}
