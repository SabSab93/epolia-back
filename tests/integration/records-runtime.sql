-- Run after the historical fixture, inside the disposable CI transaction.
SAVEPOINT test_records;
INSERT INTO student_verifications (id, student_id, updated_at)
VALUES ('20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', now());
SET LOCAL ROLE api_runtime;
INSERT INTO student_record_actions (request_id, verification_id, actor_id, action)
VALUES ('20000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000001', gen_random_uuid(), 'DOWNLOADED')
ON CONFLICT DO NOTHING;
DO $$
BEGIN
  IF NOT EXISTS (SELECT request_id FROM student_record_actions WHERE request_id = '20000000-0000-4000-8000-000000000002')
    OR has_table_privilege('student_record_actions', 'UPDATE,DELETE')
    OR has_column_privilege('student_record_actions', 'actor_id', 'SELECT')
    OR has_table_privilege('admin_runtime', 'student_record_actions', 'SELECT,INSERT,UPDATE,DELETE')
  THEN
    RAISE EXCEPTION 'Unexpected records audit privileges';
  END IF;
END $$;
ROLLBACK TO test_records;
