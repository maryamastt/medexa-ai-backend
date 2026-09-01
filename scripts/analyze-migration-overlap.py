"""Find DDL in post-baseline migrations already present in 0_squashed_baseline."""
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MIGRATIONS = ROOT / "prisma" / "migrations"
BASELINE = MIGRATIONS / "0_squashed_baseline" / "migration.sql"

TYPE_RE = re.compile(r'CREATE TYPE "([^"]+)"')
TABLE_RE = re.compile(r'CREATE TABLE "([^"]+)"')
INDEX_RE = re.compile(r'CREATE (?:UNIQUE )?INDEX "([^"]+)"')
FK_RE = re.compile(r'ADD CONSTRAINT "([^"]+)" FOREIGN KEY')


def extract(path: Path) -> dict[str, set[str]]:
    text = path.read_text(encoding="utf-8")
    return {
        "types": set(TYPE_RE.findall(text)),
        "tables": set(TABLE_RE.findall(text)),
        "indexes": set(INDEX_RE.findall(text)),
        "fks": set(FK_RE.findall(text)),
    }


def main() -> None:
    base = extract(BASELINE)
    print(f"Baseline: {len(base['types'])} types, {len(base['tables'])} tables")

    for mig in sorted(MIGRATIONS.iterdir()):
        if not mig.is_dir() or mig.name == "0_squashed_baseline":
            continue
        sql = mig / "migration.sql"
        if not sql.exists():
            continue
        cur = extract(sql)
        dup_types = cur["types"] & base["types"]
        dup_tables = cur["tables"] & base["tables"]
        dup_indexes = cur["indexes"] & base["indexes"]
        dup_fks = cur["fks"] & base["fks"]
        if not any([dup_types, dup_tables, dup_indexes, dup_fks]):
            continue
        print(f"\n{mig.name} ({sql.stat().st_size} bytes)")
        if dup_types:
            print(f"  dup types ({len(dup_types)}): {', '.join(sorted(dup_types)[:12])}")
        if dup_tables:
            print(f"  dup tables ({len(dup_tables)}): {', '.join(sorted(dup_tables)[:12])}")
        if dup_indexes:
            print(f"  dup indexes ({len(dup_indexes)}): {len(dup_indexes)} total")
        if dup_fks:
            print(f"  dup fks ({len(dup_fks)}): {len(dup_fks)} total")
        new_types = cur["types"] - base["types"]
        new_tables = cur["tables"] - base["tables"]
        if new_types:
            print(f"  NEW types: {', '.join(sorted(new_types))}")
        if new_tables:
            print(f"  NEW tables: {', '.join(sorted(new_tables))}")


if __name__ == "__main__":
    main()
