#!/usr/bin/env bash
set -euo pipefail

# Only run on the disposable PostgreSQL service used by the catalog job.
[[ ${PGDATABASE:-} == epolia_catalog_test && ${PGUSER:-} == postgres ]]
unset PGHOSTADDR PGSERVICE PGSERVICEFILE PGOPTIONS
export PGHOST=127.0.0.1
export PGDATABASE=epolia_migrations_test
export DEV_DATABASE_TARGET="local:${PGPORT:?}/$PGDATABASE"
export DATABASE_URL="postgresql://api_runtime:ci@$PGHOST:$PGPORT/$PGDATABASE"
export DIRECT_URL="postgresql://api_migrator:ci@$PGHOST:$PGPORT/$PGDATABASE"

node dist/prisma/check-dev-database.js

# Never reuse a database. Keep the existing upgrade test and its data separate.
psql -X -v ON_ERROR_STOP=1 -d epolia_catalog_test -c "CREATE DATABASE epolia_migrations_test"
psql -X -v ON_ERROR_STOP=1 <<'SQL'
CREATE ROLE api_migrator LOGIN PASSWORD 'ci';
CREATE ROLE api_runtime LOGIN PASSWORD 'ci';
CREATE ROLE admin_migrator;
CREATE ROLE admin_runtime;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT CREATE ON SCHEMA public TO api_migrator;
-- The first migration uses CREATE SCHEMA IF NOT EXISTS public.
GRANT CREATE ON DATABASE epolia_migrations_test TO api_migrator;
CREATE SCHEMA admin AUTHORIZATION admin_migrator;
SET ROLE admin_migrator;
CREATE TABLE admin.accounts (id integer PRIMARY KEY);
GRANT USAGE ON SCHEMA admin TO admin_runtime;
GRANT INSERT, SELECT ON admin.accounts TO admin_runtime;
SET ROLE admin_runtime;
INSERT INTO admin.accounts VALUES (1);
SQL

node_modules/.bin/prisma migrate deploy
psql -X -v ON_ERROR_STOP=1 <<'SQL'
REVOKE CREATE ON DATABASE epolia_migrations_test FROM api_migrator;
SET ROLE api_migrator;
GRANT INSERT, SELECT ON public.users TO api_runtime;
GRANT SELECT (migration_name, checksum, finished_at, rolled_back_at) ON public._prisma_migrations TO api_runtime;
GRANT SELECT (student_id) ON public.student_public_identities TO api_runtime;
GRANT SELECT (state) ON public.student_educations TO api_runtime;
GRANT SELECT (is_private) ON public.student_service_choices TO api_runtime;
GRANT SELECT (user_id) ON public.password_recoveries TO api_runtime;
SQL
psql -X -v ON_ERROR_STOP=1 "$DATABASE_URL" <<'SQL'
BEGIN;
INSERT INTO public.registration_challenges (email_hash, purge_at) VALUES ('fixture', now());
UPDATE public.registration_challenges SET attempts = 1 WHERE email_hash = 'fixture';
DELETE FROM public.registration_challenges WHERE email_hash = 'fixture';
ROLLBACK;
INSERT INTO public.users (id, email, birth_date, updated_at)
VALUES (gen_random_uuid(), 'migration@test.invalid', '1999-01-01', now());
SQL

# A second deploy must preserve both accounts and the schema boundary.
node_modules/.bin/prisma migrate deploy
[[ $(psql -XAt "$DATABASE_URL" -c "SELECT count(*) FROM public.users WHERE email = 'migration@test.invalid'") == 1 ]]
psql -X -v ON_ERROR_STOP=1 <<'SQL'
SET ROLE admin_runtime;
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM admin.accounts WHERE id = 1)
     OR (SELECT nspowner FROM pg_namespace WHERE nspname = 'admin') <> 'admin_migrator'::regrole
     OR has_schema_privilege('api_migrator', 'admin', 'USAGE,CREATE')
     OR has_schema_privilege('api_runtime', 'admin', 'USAGE,CREATE')
     OR has_schema_privilege('api_runtime', 'public', 'CREATE')
     OR has_schema_privilege('admin_migrator', 'public', 'CREATE')
     OR has_schema_privilege('admin_runtime', 'admin', 'CREATE')
     OR has_schema_privilege('admin_runtime', 'public', 'CREATE')
     OR has_table_privilege('admin_migrator', 'public.users', 'SELECT,INSERT,UPDATE,DELETE')
     OR has_table_privilege('admin_runtime', 'public.registration_challenges', 'SELECT,INSERT,UPDATE,DELETE')
     OR has_table_privilege('admin_runtime', 'public.users', 'SELECT,INSERT,UPDATE,DELETE')
  THEN
    RAISE EXCEPTION 'Database isolation check failed';
  END IF;
END $$;
SQL

# Startup needs read-only access to the migration history, not migration logs or DDL.
NODE_ENV=test DIRECT_URL='' node <<'JS'
const { prepareDatabase } = require('./dist/prisma/prepare-database');
const { prisma } = require('./dist/prisma/client');
prepareDatabase().finally(() => prisma.$disconnect());
JS
