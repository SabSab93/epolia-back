CREATE TYPE "EducationState" AS ENUM ('DECLARED', 'VERIFIED', 'PROPOSED', 'SUBMITTED', 'ARCHIVED');

ALTER TABLE student_educations ADD COLUMN state "EducationState" NOT NULL DEFAULT 'DECLARED';
ALTER TABLE student_service_choices ADD COLUMN is_private BOOLEAN NOT NULL DEFAULT false;

-- Protect prior approvals even when the certificate history is later purged.
-- Never infer a link from the name of a course or from the student alone.
UPDATE student_educations AS e SET state = 'VERIFIED'
WHERE EXISTS (
    SELECT 1 FROM student_verifications AS v
    WHERE v.education_id = e.id AND v.student_id = e.student_id
      AND v.status = 'APPROVED' AND e.updated_at <= v.created_at
      AND v.catalog_offer_id IS NOT DISTINCT FROM e.catalog_offer_id
);

CREATE UNIQUE INDEX student_educations_single_replacement
    ON student_educations (student_id, state) WHERE state IN ('PROPOSED', 'SUBMITTED');
