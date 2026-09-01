"""Fix Prisma model names used as SQL table names in migration files."""
from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MIGRATIONS = ROOT / "prisma" / "migrations"
SCHEMA = ROOT / "prisma" / "schema.prisma"

# Explicit fixes where RLS migration used Prisma model names instead of @@map tables.
RLS_MODEL_TO_TABLE: dict[str, str] = {
    "NoteSection": "note_section",
    "EligibilityCheck": "eligibility_check",
    "EligibilityCheckItem": "eligibility_check_item",
    "EligibilityCandidate": "eligibility_candidate",
    "EligibilityRoutingIntent": "eligibility_routing_intent",
    "DocumentRequirement": "document_requirement",
    "HicalSubmission": "hical_submission",
    "AgentRun": "agent_run",
    "AgentDecision": "agent_decision",
    "AIInvocation": "ai_invocation",
    "RagEmbedding": "rag_embedding",
    "IntegrationConnection": "integration_connections",
    "EdchCorrelation": "edch_correlation",
    "QuarantinedResource": "canonical_quarantine",
}


def schema_model_maps() -> dict[str, str]:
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
                models[current] = pending_map or _default_table(current)
            current = None
            pending_map = None
    return models


def _default_table(model: str) -> str:
  # Prisma default is model name as-is; our schema always @@map's tenant tables.
    return model


def fix_file(path: Path, mapping: dict[str, str]) -> bool:
    original = path.read_text(encoding="utf-8")
    updated = original
    for model, table in mapping.items():
        updated = updated.replace(f'"{model}"', f'"{table}"')
    if updated != original:
        path.write_text(updated, encoding="utf-8")
        return True
    return False


def main() -> None:
    maps = schema_model_maps()
    # merge: prefer explicit RLS fixes, then any model where name != map
    mapping = dict(RLS_MODEL_TO_TABLE)
    for model, table in maps.items():
        if model != table and model not in mapping:
            mapping[model] = table

    changed: list[str] = []
    for sql in sorted(MIGRATIONS.rglob("migration.sql")):
        if fix_file(sql, mapping):
            changed.append(str(sql.relative_to(ROOT)))
    if changed:
        print("Fixed table name refs in:")
        for c in changed:
            print(f"  - {c}")
    else:
        print("No table name fixes needed.")


if __name__ == "__main__":
    main()
