CREATE TYPE "StudentDocumentScanStatus" AS ENUM ('CLEAN', 'DETECTED');

ALTER TABLE "student_verifications"
    ADD COLUMN "scan_status" "StudentDocumentScanStatus";
