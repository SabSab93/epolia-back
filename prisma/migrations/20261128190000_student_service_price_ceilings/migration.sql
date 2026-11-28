BEGIN;

ALTER TABLE service_price_guides
    ADD COLUMN ceiling_cents INTEGER CHECK (ceiling_cents > 0);

-- Pilot prices chosen by Epolia. The workbook reference remains separate.
UPDATE service_price_guides SET ceiling_cents = 4000
WHERE service_reference = 159 AND pricing_type = 'FIXED';

UPDATE service_price_guides SET ceiling_cents = 3000
WHERE service_reference = 181 AND pricing_type = 'HOURLY';

COMMIT;
