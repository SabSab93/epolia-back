BEGIN;

ALTER TABLE non_cesu_service_candidates ADD COLUMN family_key TEXT;

-- Keep the domain IDs already returned to clients when display labels change.
UPDATE non_cesu_service_candidates SET family_key = family;

ALTER TABLE non_cesu_service_candidates ALTER COLUMN family_key SET NOT NULL;

COMMIT;
