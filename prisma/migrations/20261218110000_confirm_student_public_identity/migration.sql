-- CreateTable
CREATE TABLE "student_public_identities" (
    "student_id" UUID NOT NULL,
    "first_name" TEXT NOT NULL,
    "last_name_initial" TEXT NOT NULL,
    "city" TEXT NOT NULL,
    "travel_radius_km" INTEGER NOT NULL,
    "confirmed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "student_public_identities_pkey" PRIMARY KEY ("student_id")
);

-- AddForeignKey
ALTER TABLE "student_public_identities" ADD CONSTRAINT "public_identity_student_fk" FOREIGN KEY ("student_id") REFERENCES "student_profiles"("user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_public_identities" ADD CONSTRAINT "public_identity_owner_fk" FOREIGN KEY ("student_id") REFERENCES "user_profiles"("user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- All withdrawals, including automatic ones, must discard prior consent.
-- Do not populate snapshots for profiles published before this migration.
CREATE FUNCTION clear_student_public_identity() RETURNS trigger AS $$
BEGIN
    DELETE FROM student_public_identities WHERE student_id = NEW.user_id;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER student_public_identity_withdrawn
AFTER UPDATE OF status ON student_profiles
FOR EACH ROW WHEN (OLD.status = 'VISIBLE' AND NEW.status <> 'VISIBLE')
EXECUTE FUNCTION clear_student_public_identity();
