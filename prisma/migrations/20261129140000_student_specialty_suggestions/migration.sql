BEGIN;

-- CreateEnum
CREATE TYPE "SpecialtySuggestionStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- CreateTable
CREATE TABLE "student_specialty_suggestions" (
    "id" UUID NOT NULL,
    "student_id" UUID NOT NULL,
    "family_key" TEXT NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "name_key" TEXT NOT NULL,
    "description" VARCHAR(2000) NOT NULL,
    "status" "SpecialtySuggestionStatus" NOT NULL DEFAULT 'PENDING',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewed_at" TIMESTAMPTZ(6),
    "reviewed_by_id" UUID,
    "rejection_reason" VARCHAR(1000),
    "service_reference" INTEGER,
    "decision_email_sent_at" TIMESTAMPTZ(6),

    CONSTRAINT "student_specialty_suggestions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "student_specialty_suggestions_status_created_at_id_idx" ON "student_specialty_suggestions"("status", "created_at", "id");

-- CreateIndex
CREATE UNIQUE INDEX "student_specialty_suggestions_student_id_family_key_name_ke_key" ON "student_specialty_suggestions"("student_id", "family_key", "name_key");

-- AddForeignKey
ALTER TABLE "student_specialty_suggestions" ADD CONSTRAINT "student_specialty_suggestions_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "student_profiles"("user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_specialty_suggestions" ADD CONSTRAINT "student_specialty_suggestions_reviewed_by_id_fkey" FOREIGN KEY ("reviewed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_specialty_suggestions" ADD CONSTRAINT "student_specialty_suggestions_service_reference_fkey" FOREIGN KEY ("service_reference") REFERENCES "non_cesu_service_candidates"("reference") ON DELETE RESTRICT ON UPDATE CASCADE;

COMMIT;
