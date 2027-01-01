CREATE TABLE public.registration_challenges (
  email_hash TEXT PRIMARY KEY,
  requested_at TIMESTAMPTZ(3)[] NOT NULL DEFAULT ARRAY[]::TIMESTAMPTZ(3)[],
  purge_at TIMESTAMPTZ(3) NOT NULL,
  code_hash TEXT,
  code_expires_at TIMESTAMPTZ(3),
  attempts INTEGER NOT NULL DEFAULT 0,
  token_hash TEXT,
  confirmed_at TIMESTAMPTZ(3)
);
CREATE INDEX registration_challenges_purge_at_idx ON public.registration_challenges(purge_at);

-- No direct client access to temporary proofs, including in an exposed schema.
ALTER TABLE public.registration_challenges ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.registration_challenges FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON public.registration_challenges FROM anon;
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON public.registration_challenges FROM authenticated;
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'api_runtime') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.registration_challenges TO api_runtime;
    CREATE POLICY manage_registration ON public.registration_challenges FOR ALL
      TO api_runtime USING (true) WITH CHECK (true);
  END IF;
END $$;
