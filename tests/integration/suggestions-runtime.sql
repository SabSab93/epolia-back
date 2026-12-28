-- Run after the historical fixture, inside the disposable CI transaction.
SAVEPOINT test_suggestions;
INSERT INTO student_specialty_suggestions (id, student_id, family_key, name, name_key, description)
VALUES ('20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', 'demo', 'Example', 'example', 'Fixture');
SET LOCAL ROLE api_runtime;
INSERT INTO student_suggestion_actions (request_id, suggestion_id, actor_id, action)
VALUES ('20000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000001', gen_random_uuid(), 'REJECTED')
ON CONFLICT DO NOTHING;
DO $$
BEGIN
  IF NOT EXISTS (SELECT request_id FROM student_suggestion_actions WHERE request_id = '20000000-0000-4000-8000-000000000002')
    OR has_table_privilege('student_suggestion_actions', 'UPDATE,DELETE')
    OR has_column_privilege('student_suggestion_actions', 'actor_id', 'SELECT')
    OR has_table_privilege('admin_runtime', 'student_suggestion_actions', 'SELECT,INSERT,UPDATE,DELETE')
  THEN
    RAISE EXCEPTION 'Unexpected suggestions audit privileges';
  END IF;
END $$;
ROLLBACK TO test_suggestions;
