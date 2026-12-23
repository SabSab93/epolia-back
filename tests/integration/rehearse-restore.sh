#!/usr/bin/env bash
# No database parameters are accepted. Start a private socket-only cluster.
set -euo pipefail
[[ $# == 0 ]] || exit 2
env -i PATH="$PATH" bash -eu -o pipefail <<'REHEARSAL'
root=$(mktemp -d /tmp/epolia-restore.XXXXXXXX)
export PGHOST="$root" PGUSER=postgres PGPORT=5432
trap 'pg_ctl -D "$root/data" -m fast -w stop >/dev/null 2>&1 || true; rm -rf "$root"' EXIT
initdb -D "$root/data" -U postgres --auth-local=trust --auth-host=reject --no-locale -E UTF8 >/dev/null
pg_ctl -D "$root/data" -l "$root/server.log" -o "-k $root -h ''" -w start >/dev/null

sql() { psql -X -qAt -v ON_ERROR_STOP=1 -d "$@"; }
createdb rehearsal_source
createdb rehearsal_restore
for migration in prisma/migrations/*/migration.sql; do
  sql rehearsal_source -f "$migration" >/dev/null
  if [[ "$migration" == */20261004120000_init_final_mld/* ]]; then
    sql rehearsal_source -f tests/integration/legacy-fixture.sql
  fi
done

sample() {
  sql "$1" -c "SELECT u.id, u.email, u.session_version, m.description, i.unit_price_cents
    FROM users u JOIN missions m ON m.customer_user_id = u.id
    JOIN mission_items i ON i.mission_id = m.id ORDER BY u.id, i.id"
}
before=$(sample rehearsal_source)
[[ "$before" == *'legacy-customer@test.invalid'*'Historical mission|1450' ]]
pg_dump -Fc -d rehearsal_source -f "$root/snapshot.dump"
# A change after the backup must survive on the source only.
sql rehearsal_source -c "UPDATE missions SET description = 'After backup'"
if pg_restore --exit-on-error -d rehearsal_restore < /dev/null 2>/dev/null; then
  echo 'Unexpected success with an empty archive' >&2
  exit 1
fi
pg_restore --exit-on-error --single-transaction -d rehearsal_restore "$root/snapshot.dump"
[[ $(sample rehearsal_restore) == "$before" ]]
[[ $(sample rehearsal_source) == *'After backup|1450' ]]
echo 'Verified isolated restore, rejected empty archive and preserved newer source data.'
REHEARSAL
