-- WP-71/72: BRVR seed only (schema already in 0_squashed_baseline).
INSERT INTO "brvr_rule" ("id", "ecl_vr_id", "object", "element", "rule", "transactions", "local", "created_at", "updated_at")
VALUES
  (gen_random_uuid(), 'ECL-VR-017', 'Diagnosis', 'Type', 'A claim must have exactly one Principal Diagnosis.', '["Claim.Submission"]', true, NOW(), NOW()),
  (gen_random_uuid(), 'ECL-VR-014', 'Claim', 'Gross', 'Gross amount must be greater than or equal to PatientShare + Net.', '["Claim.Submission"]', true, NOW(), NOW()),
  (gen_random_uuid(), 'ECL-VR-043', 'Activity', 'Clinician', 'Clinician ID must be a valid DHA license format.', '["Claim.Submission"]', true, NOW(), NOW())
ON CONFLICT ("ecl_vr_id") DO NOTHING;
