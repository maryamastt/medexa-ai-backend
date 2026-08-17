"""Document checklist from prior_auth_policy.required_docs (WP-67 missing list)."""

from __future__ import annotations

from apps.preauth.types import ClinicalSnapshot


def missing_documents_for(
    snapshot: ClinicalSnapshot, *, required_docs: list[str] | tuple[str, ...]
) -> list[str]:
    """
    Facts documents map: { "mri_report": true, ... }.
    Any required label without a truthy provided flag is Missing (fail-closed).
    """
    provided = snapshot.facts.get("documents") or {}
    if not isinstance(provided, dict):
        provided = {}
    missing: list[str] = []
    for label in required_docs:
        key = str(label)
        # accept either exact label or slug form
        slug = key.lower().replace(" ", "_")
        if provided.get(key) or provided.get(slug):
            continue
        missing.append(key)
    return missing
