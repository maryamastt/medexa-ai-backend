"""Strip UTF-8 BOM from Prisma migration SQL files (Postgres rejects \\ufeff)."""
from __future__ import annotations

from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MIGRATIONS = ROOT / "prisma" / "migrations"


def main() -> None:
    fixed: list[str] = []
    for sql in sorted(MIGRATIONS.rglob("migration.sql")):
        raw = sql.read_bytes()
        if not raw.startswith(b"\xef\xbb\xbf"):
            continue
        sql.write_bytes(raw[3:])
        fixed.append(str(sql.relative_to(ROOT)))
    if fixed:
        print("Removed UTF-8 BOM from:")
        for path in fixed:
            print(f"  - {path}")
    else:
        print("No BOM found.")


if __name__ == "__main__":
    main()
