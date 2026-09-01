"""Validate migration SQL table references against baseline + schema @@map names."""
from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MIGRATIONS = ROOT / "prisma" / "migrations"
BASELINE = MIGRATIONS / "0_squashed_baseline" / "migration.sql"
SCHEMA = ROOT / "prisma" / "schema.prisma"

TABLE_REF_RE = re.compile(r'(?:ALTER TABLE|ON)\s+"([^"]+)"', re.IGNORECASE)
CREATE_TABLE_RE = re.compile(r'CREATE TABLE "([^"]+)"')


def baseline_tables() -> set[str]:
    text = BASELINE.read_text(encoding="utf-8")
    return set(CREATE_TABLE_RE.findall(text))


def schema_maps() -> dict[str, str]:
    """model Name -> db table from @@map."""
    text = SCHEMA.read_text(encoding="utf-8")
    models: dict[str, str] = {}
    current: str | None = None
    for line in text.splitlines():
        m = re.match(r"model\s+(\w+)\s+\{", line)
        if m:
            current = m.group(1)
            models[current] = current  # default
            continue
        if current and "@@map(" in line:
            mm = re.search(r'@@map\("([^"]+)"\)', line)
            if mm:
                models[current] = mm.group(1)
            current = None
        elif current and line.strip() == "}":
            current = None
    return models


def refs_in(path: Path) -> set[str]:
    return set(TABLE_REF_RE.findall(path.read_text(encoding="utf-8")))


def main() -> None:
    base = baseline_tables()
    maps = schema_maps()
    print(f"Baseline tables: {len(base)}")

    missing: list[tuple[str, str]] = []
    for mig in sorted(MIGRATIONS.iterdir()):
        if not mig.is_dir():
            continue
        sql = mig / "migration.sql"
        if not sql.exists():
            continue
        for ref in sorted(refs_in(sql)):
            if ref in base:
                continue
            # maybe PascalCase model name -> map
            mapped = maps.get(ref)
            if mapped and mapped in base:
                missing.append((mig.name, f'{ref} -> use "{mapped}"'))
            elif ref not in base:
                missing.append((mig.name, f'{ref} NOT IN BASELINE (map={mapped})'))

    if not missing:
        print("All migration table refs exist in baseline.")
        return
    print("Mismatched table refs:")
    for mig, msg in missing:
        print(f"  {mig}: {msg}")


if __name__ == "__main__":
    main()
