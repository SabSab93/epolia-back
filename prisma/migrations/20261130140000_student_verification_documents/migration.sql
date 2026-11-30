ALTER TABLE "student_verifications"
    ALTER COLUMN "school_document_storage_key" DROP NOT NULL,
    ADD COLUMN "rejection_reason" TEXT,
    ADD COLUMN "education_id" UUID,
    ADD COLUMN "academic_year_start" INTEGER,
    ADD COLUMN "catalog_offer_id" VARCHAR(255),
    ADD COLUMN "approval_email_sent_at" TIMESTAMPTZ(6),
    ADD CONSTRAINT "student_verifications_education_id_fkey"
        FOREIGN KEY ("education_id") REFERENCES "student_educations"("id")
        ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "student_verification_object_cleanup" (
    "storage_key" TEXT NOT NULL,
    "delete_after" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "student_verification_object_cleanup_pkey" PRIMARY KEY ("storage_key")
);

CREATE INDEX "student_verification_object_cleanup_delete_after_idx"
    ON "student_verification_object_cleanup" ("delete_after");
