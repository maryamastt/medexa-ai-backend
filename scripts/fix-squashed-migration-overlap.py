"""
Make post-baseline migrations idempotent against 0_squashed_baseline replay.

When a squashed baseline was added, older incremental migrations were kept for
history but their CREATE statements are already in the baseline. Shadow replay
then fails with "already exists" (types/tables/indexes/FKs).

This script rewrites known-redundant migrations to no-ops or keeps only net-new
statements (e.g. seed data).
"""
from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MIGRATIONS = ROOT / "prisma" / "migrations"
BASELINE = MIGRATIONS / "0_squashed_baseline" / "migration.sql"

NOOP_HEADER = """-- Objects in this migration are included in 0_squashed_baseline.
-- Retained for migration ordering/history; shadow replay is a no-op.
SELECT 1;
"""

BRVR_SEED = """-- WP-71/72: BRVR seed only (schema already in 0_squashed_baseline).
INSERT INTO "brvr_rule" ("id", "ecl_vr_id", "object", "element", "rule", "transactions", "local", "created_at", "updated_at")
VALUES
  (gen_random_uuid(), 'ECL-VR-017', 'Diagnosis', 'Type', 'A claim must have exactly one Principal Diagnosis.', '["Claim.Submission"]', true, NOW(), NOW()),
  (gen_random_uuid(), 'ECL-VR-014', 'Claim', 'Gross', 'Gross amount must be greater than or equal to PatientShare + Net.', '["Claim.Submission"]', true, NOW(), NOW()),
  (gen_random_uuid(), 'ECL-VR-043', 'Activity', 'Clinician', 'Clinician ID must be a valid DHA license format.', '["Claim.Submission"]', true, NOW(), NOW())
ON CONFLICT ("ecl_vr_id") DO NOTHING;
"""

# Fully superseded by baseline — safe no-op.
FULL_NOOP = {
    "20260824100000_claim_submission_step0",
    "20260824120000_wp73_wp74_xml_entities",
    "20260824140000_wp24_wp25_encounter_document_foundation",
    "20260828143000_scribe_session_ambient",
}

# Keep only seed / incremental logic not in baseline.
CUSTOM = {
    "20260824110000_wp71_wp72_upstream": BRVR_SEED,
}


def baseline_objects() -> dict[str, set[str]]:
    text = BASELINE.read_text(encoding="utf-8")
    return {
        "types": set(re.findall(r'CREATE TYPE "([^"]+)"', text)),
        "tables": set(re.findall(r'CREATE TABLE "([^"]+)"', text)),
        "indexes": set(re.findall(r'CREATE (?:UNIQUE )?INDEX "([^"]+)"', text)),
        "fks": set(re.findall(r'ADD CONSTRAINT "([^"]+)" FOREIGN KEY', text)),
    }


def strip_redundant_sql(sql: str, base: dict[str, set[str]]) -> str:
    """Drop CREATE TYPE/TABLE/INDEX and duplicate FK lines present in baseline."""
    out: list[str] = []
    skip_until_semicolon = False
    for line in sql.splitlines():
        stripped = line.strip()
        if stripped.startswith("CREATE TYPE \""):
            m = re.match(r'CREATE TYPE "([^"]+)"', stripped)
            if m and m.group(1) in base["types"]:
                skip_until_semicolon = True
                continue
        if stripped.startswith("CREATE TABLE \""):
            m = re.match(r'CREATE TABLE "([^"]+)"', stripped)
            if m and m.group(1) in base["tables"]:
                skip_until_semicolon = True
                continue
        if stripped.startswith("CREATE INDEX \"") or stripped.startswith("CREATE UNIQUE INDEX \""):
            m = re.search(r'INDEX "([^"]+)"', stripped)
            if m and m.group(1) in base["indexes"]:
                continue
        if "ADD CONSTRAINT \"" in stripped and "FOREIGN KEY" in stripped:
            m = re.search(r'ADD CONSTRAINT "([^"]+)" FOREIGN KEY', stripped)
            if m and m.group(1) in base["fks"]:
                continue
        if skip_until_semicolon:
            if stripped.endswith(");"):
                skip_until_semicolon = False
            continue
        out.append(line)
    return "\n".join(out).strip() + "\n"


def main() -> None:
    base = baseline_objects()
    changed: list[str] = []

    for name in FULL_NOOP:
        path = MIGRATIONS / name / "migration.sql"
        if not path.exists():
            continue
        path.write_text(NOOP_HEADER, encoding="utf-8")
        changed.append(name)

    for name, content in CUSTOM.items():
        path = MIGRATIONS / name / "migration.sql"
        if path.exists():
            path.write_text(content, encoding="utf-8")
            changed.append(name)

    # Any remaining migration that still starts with CREATE TYPE in baseline: auto-strip
    for mig in sorted(MIGRATIONS.iterdir()):
        if not mig.is_dir() or mig.name in FULL_NOOP or mig.name in CUSTOM:
            continue
        if mig.name == "0_squashed_baseline":
            continue
        path = mig / "migration.sql"
        if not path.exists():
            continue
        original = path.read_text(encoding="utf-8")
        if not re.search(r'CREATE TYPE "', original):
            continue
        first_type = re.search(r'CREATE TYPE "([^"]+)"', original)
        if first_type and first_type.group(1) in base["types"]:
            cleaned = strip_redundant_sql(original, base)
            if cleaned.strip() and cleaned != original:
                path.write_text(cleaned, encoding="utf-8")
                changed.append(mig.name)

    print("Updated migrations:")
    for c in changed:
        print(f"  - {c}")


if __name__ == "__main__":
    main()
