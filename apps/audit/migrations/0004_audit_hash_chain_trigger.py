"""
DB-enforced hash chain + append-only guarantee for audit_event (§3.3.14, WP-156/157).

sequence/prev_hash/hash are computed here, not in application code, so the
chain can't be forged by anything running as the app (or even as a DB
superuser via UPDATE/DELETE — see the immutability triggers below; GRANT-based
REVOKE UPDATE/DELETE alone would not stop a superuser/RLS-bypass role, which is
exactly the connection this project runs under on Supabase).

Hash formula per the LLD note: hash = SHA-256(prev_hash || canonical(row)),
canonical(row) being a deterministic serialization of the event's business
columns.
"""
from django.db import migrations


CHAIN_FUNCTION_SQL = """
CREATE OR REPLACE FUNCTION trg_audit_event_chain() RETURNS trigger AS $$
DECLARE
    prev_seq bigint;
    prev_hash_val bytea;
    canonical text;
BEGIN
    -- Serialize concurrent inserts for the same tenant so two transactions
    -- can't both read the same "last row" and compute a colliding sequence.
    PERFORM pg_advisory_xact_lock(hashtextextended(NEW.tenant_id::text, 0));

    SELECT sequence, hash INTO prev_seq, prev_hash_val
    FROM audit_event
    WHERE tenant_id = NEW.tenant_id
    ORDER BY sequence DESC
    LIMIT 1;

    NEW.sequence := COALESCE(prev_seq, 0) + 1;
    NEW.prev_hash := prev_hash_val;

    canonical := concat_ws('|',
        NEW.tenant_id::text,
        COALESCE(NEW.case_id::text, ''),
        NEW.actor,
        NEW.action,
        COALESCE(NEW.detail, ''),
        COALESCE(NEW.reason_category, ''),
        COALESCE(NEW.reason_notes, ''),
        NEW.occurred_at::text,
        NEW.sequence::text
    );

    NEW.hash := digest(COALESCE(NEW.prev_hash, ''::bytea) || convert_to(canonical, 'UTF8'), 'sha256');

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_audit_event_chain
BEFORE INSERT ON audit_event
FOR EACH ROW EXECUTE FUNCTION trg_audit_event_chain();
"""

CHAIN_FUNCTION_REVERSE_SQL = """
DROP TRIGGER IF EXISTS trg_audit_event_chain ON audit_event;
DROP FUNCTION IF EXISTS trg_audit_event_chain();
"""

IMMUTABLE_FUNCTION_SQL = """
CREATE OR REPLACE FUNCTION trg_audit_event_immutable() RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION 'audit_event is append-only: % is not permitted', TG_OP;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_audit_event_no_update
BEFORE UPDATE ON audit_event
FOR EACH ROW EXECUTE FUNCTION trg_audit_event_immutable();

CREATE TRIGGER trg_audit_event_no_delete
BEFORE DELETE ON audit_event
FOR EACH ROW EXECUTE FUNCTION trg_audit_event_immutable();
"""

IMMUTABLE_FUNCTION_REVERSE_SQL = """
DROP TRIGGER IF EXISTS trg_audit_event_no_update ON audit_event;
DROP TRIGGER IF EXISTS trg_audit_event_no_delete ON audit_event;
DROP FUNCTION IF EXISTS trg_audit_event_immutable();
"""


class Migration(migrations.Migration):

    dependencies = [
        ("audit", "0003_remove_provenance_provenance_model_i_796eb1_idx_and_more"),
    ]

    operations = [
        migrations.RunSQL(CHAIN_FUNCTION_SQL, reverse_sql=CHAIN_FUNCTION_REVERSE_SQL),
        migrations.RunSQL(IMMUTABLE_FUNCTION_SQL, reverse_sql=IMMUTABLE_FUNCTION_REVERSE_SQL),
    ]
