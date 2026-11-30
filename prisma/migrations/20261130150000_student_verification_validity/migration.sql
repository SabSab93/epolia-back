ALTER TABLE "student_verifications"
    ADD COLUMN "valid_from" DATE,
    ADD COLUMN "valid_until" DATE,
    ADD COLUMN "reminder_on" DATE,
    ADD COLUMN "renewal_deadline" DATE,
    ADD COLUMN "replaced_on" DATE,
    ADD COLUMN "renewal_email_sent_at" TIMESTAMPTZ(6);

CREATE INDEX "student_verifications_status_reminder_on_idx"
    ON "student_verifications" ("status", "reminder_on");
