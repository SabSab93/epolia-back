-- The onboarding now uses the "hors Cesu" catalog and never sets the former
-- catalog's domain: a published profile no longer needs one.
ALTER TABLE "student_profiles"
    DROP CONSTRAINT "student_profiles_visible_requires_domain";
