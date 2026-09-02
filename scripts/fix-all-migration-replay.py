"""Comprehensive migration replay fixer and validator."""
from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MIGRATIONS = ROOT / "prisma" / "migrations"
BASELINE = MIGRATIONS / "0_squashed_baseline" / "migration.sql"
SCHEMA = ROOT / "prisma" / "schema.prisma"

CREATE_TYPE_RE = re.compile(r'CREATE TYPE "([^"]+)"')
CREATE_TABLE_RE = re.compile(r'CREATE TABLE "([^"]+)"')
TABLE_REF_RE = re.compile(r'(?:ALTER TABLE|ON)\s+"([^"]+)"', re.IGNORECASE)
RLS_ENABLE_RE = re.compile(r'ALTER TABLE "([^"]+)" ENABLE ROW LEVEL SECURITY')
POLICY_RE = re.compile(
    r'CREATE POLICY "([^"]+)" ON "([^"]+)"',
    re.IGNORECASE,
)

NOOP_HEADER = """-- Squashed into 0_squashed_baseline or superseded by an earlier migration.
-- Retained for migration ordering/history; shadow replay is a no-op.
SELECT 1;
"""

RLS_IDEMPOTENT_TEMPLATE = '''-- Idempotent tenant RLS (safe when enable_rls already applied policies).
DO $$ BEGIN
  ALTER TABLE "{table}" ENABLE ROW LEVEL SECURITY;
  ALTER TABLE "{table}" FORCE ROW LEVEL SECURITY;
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = '{table}' AND policyname = 'tenant_isolation'
  ) THEN
    CREATE POLICY "tenant_isolation" ON "{table}"
      FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);
  END IF;
END $$;
'''


def baseline_objects() -> tuple[set[str], set[str]]:
    text = BASELINE.read_text(encoding="utf-8")
    return set(CREATE_TYPE_RE.findall(text)), set(CREATE_TABLE_RE.findall(text))


def schema_maps() -> dict[str, str]:
    text = SCHEMA.read_text(encoding="utf-8")
    models: dict[str, str] = {}
    current: str | None = None
    pending_map: str | None = None
    for line in text.splitlines():
        m = re.match(r"model\s+(\w+)\s+\{", line)
        if m:
            current = m.group(1)
            pending_map = None
            continue
        if current is None:
            continue
        mm = re.search(r'@@map\("([^"]+)"\)', line)
        if mm:
            pending_map = mm.group(1)
        if line.strip() == "}":
            if current:
                models[current] = pending_map or current
            current = None
    return models


def policies_by_migration() -> dict[str, list[tuple[str, str]]]:
    out: dict[str, list[tuple[str, str]]] = {}
    for sql in sorted(MIGRATIONS.rglob("migration.sql")):
        mig = sql.parent.name
        text = sql.read_text(encoding="utf-8")
        out[mig] = POLICY_RE.findall(text)
    return out


def fix_rls_preauth_overlap() -> None:
    """Make rls_preauth_tables idempotent OR noop if fully covered by enable_rls."""
    enable_path = MIGRATIONS / "20260826000000_enable_rls" / "migration.sql"
    preauth_path = MIGRATIONS / "20260827120000_rls_preauth_tables" / "migration.sql"
    if not enable_path.exists() or not preauth_path.exists():
        return

    enable_tables = set(RLS_ENABLE_RE.findall(enable_path.read_text(encoding="utf-8")))
    preauth_tables = set(RLS_ENABLE_RE.findall(preauth_path.read_text(encoding="utf-8")))
    overlap = sorted(enable_tables & preauth_tables)
    only_preauth = sorted(preauth_tables - enable_tables)

    if not only_preauth:
        preauth_path.write_text(
            """-- All tables now have tenant RLS from 20260826000000_enable_rls (after @@map name fix).
-- Retained for migration ordering; shadow replay is a no-op.
SELECT 1;
""",
            encoding="utf-8",
        )
        print(f"rls_preauth_tables: full noop (overlap={len(overlap)})")
        return

  # partial overlap: idempotent blocks for remaining tables only
    blocks = [
        "-- Idempotent pre-auth RLS for tables not covered by enable_rls at authoring time.\n"
    ]
    for table in only_preauth:
        blocks.append(RLS_IDEMPOTENT_TEMPLATE.format(table=table))
    preauth_path.write_text("\n".join(blocks) + "\n", encoding="utf-8")
    print(f"rls_preauth_tables: idempotent for {only_preauth}, skipped overlap {overlap}")


def validate() -> list[str]:
    errors: list[str] = []
    base_types, base_tables = baseline_objects()
    maps = schema_maps()

    seen_policies: dict[tuple[str, str], str] = {}
    for mig in sorted(MIGRATIONS.iterdir()):
        if not mig.is_dir():
            continue
        sql = mig / "migration.sql"
        if not sql.exists():
            continue
        text = sql.read_bytes()
        if text.startswith(b"\xef\xbb\xbf"):
            errors.append(f"{sql.relative_to(ROOT)}: UTF-8 BOM")

        content = text.decode("utf-8-sig")
        name = mig.name
        if name == "0_squashed_baseline":
            continue
        if "SELECT 1;" in content and (
            "no-op" in content.lower() or "squashed" in content.lower()
        ):
            continue

        for typ in CREATE_TYPE_RE.findall(content):
            if typ in base_types and "IF NOT EXISTS" not in content:
                errors.append(f"{name}: CREATE TYPE {typ} duplicates baseline")

        for tbl in CREATE_TABLE_RE.findall(content):
            if tbl in base_tables and "IF NOT EXISTS" not in content:
                errors.append(f"{name}: CREATE TABLE {tbl} duplicates baseline")

        for ref in TABLE_REF_RE.findall(content):
            if ref in base_tables:
                continue
            if ref in maps and maps[ref] in base_tables:
                errors.append(f"{name}: table ref {ref} should be {maps[ref]}")

        for policy, table in POLICY_RE.findall(content):
            if "IF NOT EXISTS" in content or "pg_policies" in content:
                continue
            key = (table, policy)
            if key in seen_policies:
                errors.append(
                    f"{name}: duplicate CREATE POLICY {policy} on {table} "
                    f"(first in {seen_policies[key]})",
                )
            else:
                seen_policies[key] = name

    return errors


def main() -> None:
    fix_rls_preauth_overlap()
    errors = validate()
    if errors:
        print("Migration validation FAILED:", file=sys.stderr)
        for e in errors:
            print(f"  - {e}", file=sys.stderr)
        sys.exit(1)
    print("Migration validation OK (policies, BOM, baseline overlap).")


if __name__ == "__main__":
    main()
