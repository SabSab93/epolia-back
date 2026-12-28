-- Staged for isolated tests only. Promote to prisma/migrations after approval.
CREATE TABLE "student_suggestion_actions" (
  "request_id" UUID PRIMARY KEY,
  "suggestion_id" UUID NOT NULL REFERENCES "student_specialty_suggestions"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "actor_id" UUID NOT NULL,
  "action" TEXT NOT NULL CHECK ("action" IN ('EMAIL_RETRY', 'APPROVED', 'REJECTED')),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "student_suggestion_actions_suggestion_id_idx" ON "student_suggestion_actions" ("suggestion_id");
ALTER TABLE "student_suggestion_actions" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "student_suggestion_actions" FROM PUBLIC;
DO $$
DECLARE
  client_role name;
BEGIN
  FOR client_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated')
  LOOP
    EXECUTE format('REVOKE ALL ON public.student_suggestion_actions FROM %I', client_role);
  END LOOP;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'api_runtime') THEN
    REVOKE ALL ON public.student_suggestion_actions FROM api_runtime;
    GRANT INSERT, SELECT (request_id) ON public.student_suggestion_actions TO api_runtime;
    CREATE POLICY append_action ON public.student_suggestion_actions FOR INSERT TO api_runtime WITH CHECK (true);
    CREATE POLICY check_request ON public.student_suggestion_actions FOR SELECT TO api_runtime USING (true);
  END IF;
END $$;
