ALTER TABLE "student_profiles"
    ADD COLUMN "travel_radius_km" INTEGER
    CHECK ("travel_radius_km" > 0);
