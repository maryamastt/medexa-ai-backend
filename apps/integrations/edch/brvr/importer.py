"""
Import the eClaimLink BRVR register (WP-52).

DHA rows (`local=False`) are inserted once and never updated — the base
register is verbatim/immutable. Local Medexa edits (`local=True`) are
upserted on their own ids and never overwrite a DHA row.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Iterable

from apps.integrations.edch.brvr.catalog import LOAD_BEARING_RULES, REGISTER_VERSION
from apps.rules.models import BrvrRule

DEFAULT_FIXTURE = Path(__file__).resolve().parent / "fixtures" / "ecl_vr_register_2022-04-18.json"


def import_brvr_register(
    rows: Iterable[dict[str, Any]] | None = None,
    *,
    version: str = REGISTER_VERSION,
) -> dict[str, int | str]:
    """
    Idempotent import. Returns counts: created / skipped_immutable / local_upserts.
    """
    payload = list(rows) if rows is not None else LOAD_BEARING_RULES
    created = 0
    skipped = 0
    local_upserts = 0
    for row in payload:
        ecl_vr_id = str(row["ecl_vr_id"]).strip()
        is_local = bool(row.get("local"))
        defaults = {
            "object": row.get("object") or "",
            "element": row.get("element") or "",
            "rule": row.get("rule") or "",
            "transactions": list(row.get("transactions") or []),
            "local": is_local,
        }
        existing = BrvrRule.objects.filter(ecl_vr_id=ecl_vr_id).first()
        if existing is None:
            BrvrRule.objects.create(ecl_vr_id=ecl_vr_id, **defaults)
            created += 1
            continue
        if not existing.local and not is_local:
            # DHA base is immutable — do not rewrite rule text on re-import.
            skipped += 1
            continue
        if existing.local and not is_local:
            # Never let a DHA import overwrite a local overlay id.
            skipped += 1
            continue
        if is_local:
            for field, value in defaults.items():
                setattr(existing, field, value)
            existing.save()
            local_upserts += 1
    return {
        "version": version,
        "created": created,
        "skipped_immutable": skipped,
        "local_upserts": local_upserts,
    }


def import_brvr_register_from_path(path: str | Path | None = None) -> dict[str, int | str]:
    fixture = Path(path) if path else DEFAULT_FIXTURE
    if not fixture.exists():
        return import_brvr_register()
    data = json.loads(fixture.read_text(encoding="utf-8"))
    version = data.get("version") or REGISTER_VERSION
    return import_brvr_register(data.get("rules") or [], version=version)
