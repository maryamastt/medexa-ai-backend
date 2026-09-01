"""Remove duplicate remittance/reconciliation tables from squashed baseline; keep era_meta on first block."""
from pathlib import Path

MIGRATION = Path(__file__).resolve().parents[1] / "prisma/migrations/0_squashed_baseline/migration.sql"
ERA_META_LINE = '    "era_meta" JSONB NOT NULL DEFAULT \'{}\','


def main() -> None:
    lines = MIGRATION.read_text(encoding="utf-8").splitlines()
    starts = [
        i
        for i, line in enumerate(lines)
        if line.strip() == 'CREATE TABLE "remittance" ('
    ]
    if len(starts) != 2:
        raise SystemExit(f"Expected 2 remittance blocks, found {len(starts)} at {starts}")

    first, second = starts
    first_block = "\n".join(lines[first : second])
    if "era_meta" not in first_block:
        insert_at = None
        for i in range(first, second):
            if lines[i].strip() == '"parse_error" TEXT,':
                insert_at = i + 1
                break
        if insert_at is None:
            raise SystemExit("Could not find parse_error line in first remittance block")
        lines.insert(insert_at, ERA_META_LINE)
        # shift second index after insert
        second += 1
        print(f"Inserted era_meta at line {insert_at + 1}")

    # Drop from blank lines before duplicate CREATE through end of duplicate FKs
    drop_start = second
    while drop_start > 0 and lines[drop_start - 1].strip() == "":
        drop_start -= 1

    drop_end = second
    while drop_end < len(lines):
        line = lines[drop_end].strip()
        if line.startswith('ALTER TABLE "reconciliation" ADD CONSTRAINT "reconciliation_agent_decision_id_fkey"'):
            drop_end += 1
            break
        drop_end += 1
    else:
        raise SystemExit("Could not find end of duplicate FK block")

    # Trim trailing blank lines in duplicate tail
    while drop_end < len(lines) and lines[drop_end].strip() == "":
        drop_end += 1

    removed = drop_end - drop_start
    new_lines = lines[:drop_start] + lines[drop_end:]
    MIGRATION.write_text("\n".join(new_lines) + "\n", encoding="utf-8")

    # verify
    text = MIGRATION.read_text(encoding="utf-8")
    count = text.count('CREATE TABLE "remittance" (')
    if count != 1:
        raise SystemExit(f"After fix, remittance CREATE count = {count} (expected 1)")
    if "era_meta" not in text:
        raise SystemExit("era_meta missing after fix")
    print(f"Removed {removed} lines ({drop_start + 1}-{drop_end})")
    print(f"New line count: {len(new_lines)}")


if __name__ == "__main__":
    main()
