-- Phase 0 corrective migration
-- LLD §3.9.3 p74 — extend eclaim_payload.transaction_type vocabulary
-- Implementation stores CharField choices (not Postgres ENUM). Enforce via CHECK.

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_eclaim_payload_transaction_type'
  ) THEN
    ALTER TABLE eclaim_payload DROP CONSTRAINT chk_eclaim_payload_transaction_type;
  END IF;

  ALTER TABLE eclaim_payload
    ADD CONSTRAINT chk_eclaim_payload_transaction_type
    CHECK (transaction_type IN (
      'Claim.Submission',
      'Prior.Request',
      'Remittance.Advice',
      'Person.Register',
      'Electronic.Referral',
      'eRx.Request'
    ));
END $$;

COMMENT ON COLUMN eclaim_payload.transaction_type IS
  'LLD §3.9.3 six eClaimLink transactions; XML body remains in S3 via xml_s3_key';
