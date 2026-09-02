-- WP-174: patient notification/decision consistency + performance ordering.
BEGIN;

ALTER TABLE service_order DROP CONSTRAINT IF EXISTS chk_service_order_patient_notification_consistency;
ALTER TABLE service_order ADD CONSTRAINT chk_service_order_patient_notification_consistency
  CHECK (
    (patient_notified_at IS NULL AND patient_decision IS NULL)
    OR (patient_notified_at IS NOT NULL AND patient_decision IS NOT NULL)
  );

ALTER TABLE service_order DROP CONSTRAINT IF EXISTS chk_service_order_performed_after_notification;
ALTER TABLE service_order ADD CONSTRAINT chk_service_order_performed_after_notification
  CHECK (
    performed_at IS NULL
    OR patient_notified_at IS NULL
    OR performed_at >= patient_notified_at
  );

COMMIT;
