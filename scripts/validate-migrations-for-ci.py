#!/usr/bin/env python3
"""
Pre-flight checks for Prisma migration replay (CI shadow DB).

Fails fast on issues that break `prisma migrate diff --from-migrations`:
  - UTF-8 BOM in migration SQL
  - Post-baseline CREATE TYPE/TABLE duplicated from 0_squashed_baseline
  - SQL table refs that use Prisma model names instead of @@map table names
  - Duplicate CREATE POLICY on the same table across migrations (unless idempotent)
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MIGRATIONS = ROOT / "prisma" / "migrations"
BASELINE = MIGRATIONS / "0_squashed_baseline" / "migration.sql"
SCHEMA = ROOT / "prisma" / "schema.prisma"

CREATE_TYPE_RE = re.compile(r'CREATE TYPE "([^"]+)"')
CREATE_TABLE_RE = re.compile(r'CREATE TABLE(?: IF NOT EXISTS)? "([^"]+)"')
TABLE_REF_RE = re.compile(r'(?:ALTER TABLE|ON)\s+"([^"]+)"', re.IGNORECASE)
POLICY_RE = re.compile(r'CREATE POLICY "([^"]+)" ON "([^"]+)"', re.IGNORECASE)


def fail(msg: str) -> None:
    print(f"ERROR: {msg}", file=sys.stderr)
    sys.exit(1)


def is_noop_migration(text: str) -> bool:
    lower = text.lower()
    return "select 1;" in lower and (
        "no-op" in lower or "squashed" in lower or "superseded" in lower
    )


def is_idempotent_rls(text: str) -> bool:
    return "pg_policies" in text and "if not exists" in text.lower()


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


def main() -> None:
    if not BASELINE.exists():
        fail("Missing 0_squashed_baseline/migration.sql")

    base_types, base_tables = baseline_objects()
    maps = schema_maps()
    known_tables = set(base_tables)
    errors: list[str] = []
    seen_policies: dict[tuple[str, str], str] = {}

    for sql in sorted(MIGRATIONS.rglob("migration.sql")):
        rel = sql.relative_to(ROOT)
        raw = sql.read_bytes()
        if raw.startswith(b"\xef\xbb\xbf"):
            errors.append(f"{rel}: UTF-8 BOM at start of file")

        text = raw.decode("utf-8-sig")
        mig = sql.parent.name
        if mig == "0_squashed_baseline":
            continue

        if is_noop_migration(text):
            continue

        created_here = set(CREATE_TABLE_RE.findall(text))

        if not is_idempotent_rls(text):
            for policy, table in POLICY_RE.findall(text):
                key = (table, policy)
                if key in seen_policies:
                    errors.append(
                        f"{rel}: duplicate CREATE POLICY \"{policy}\" on \"{table}\" "
                        f"(first in {seen_policies[key]})",
                    )
                else:
                    seen_policies[key] = mig

        for typ in CREATE_TYPE_RE.findall(text):
            if typ in base_types and "IF NOT EXISTS" not in text:
                errors.append(f"{rel}: CREATE TYPE \"{typ}\" already in baseline")
        for tbl in created_here:
            if "IF NOT EXISTS" in text:
                continue
            if tbl in base_tables:
                errors.append(f"{rel}: CREATE TABLE \"{tbl}\" already in baseline")

        allowed_refs = known_tables | created_here
        for ref in TABLE_REF_RE.findall(text):
            if ref in allowed_refs:
                continue
            if ref in maps and maps[ref] in allowed_refs:
                errors.append(
                    f"{rel}: table ref \"{ref}\" should be \"{maps[ref]}\" (@@map)",
                )
            elif ref not in known_tables and ref not in maps:
                errors.append(f"{rel}: table ref \"{ref}\" not in baseline")

        known_tables |= created_here

    if errors:
        print("Migration validation failed:\n", file=sys.stderr)
        for e in errors:
            print(f"  - {e}", file=sys.stderr)
        sys.exit(1)

    print("Migration validation OK.")


if __name__ == "__main__":
    main()
