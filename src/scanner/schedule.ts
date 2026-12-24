const parisHour = new Intl.DateTimeFormat('fr-FR', {
  timeZone: 'Europe/Paris',
  hourCycle: 'h23',
  hour: '2-digit',
});

export const idleMs = 10 * 60_000;

// The Paris offset never changes during the 08:00–21:00 window.
export function remainingWindow(env: string | undefined, now = new Date()) {
  if (env === 'prod') return Infinity;
  const hour = Number(
    parisHour.formatToParts(now).find((part) => part.type === 'hour')?.value,
  );
  if (env !== 'dev' || !Number.isFinite(hour) || hour < 8 || hour >= 21)
    return 0;
  return (21 - hour) * 3_600_000 - (now.getTime() % 3_600_000);
}
