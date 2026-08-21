"""Append-only audit helper for LLD §3.3.14 audit_event."""
from __future__ import annotations

from apps.audit.models import AuditEvent
from apps.common.enums import AuditAction


def log_event(
    *,
    action: str,
    detail: str = "",
    tenant=None,
    organization=None,
    case=None,
    actor=None,
    reason_category: str | None = None,
    reason_notes: str | None = None,
    # Legacy kwargs ignored during cutover:
    entity_type: str = "",
    entity_id: str = "",
    actor_type: str = "user",
    claim_id: str = "",
    payload: dict | None = None,
    encounter=None,
) -> AuditEvent:
    tenant = tenant or organization
    if tenant is None:
        raise ValueError("tenant required for audit_event")

    actor_text = actor
    if actor is not None and not isinstance(actor, str):
        actor_text = getattr(actor, "email", None) or getattr(actor, "display_name", None) or str(actor)

    # Map free-text action onto enum when possible.
    action_value = action
    for choice in AuditAction.values:
        if choice.lower() == str(action).lower() or choice == action:
            action_value = choice
            break

    # sequence/prev_hash/hash are computed by the trg_audit_event_chain DB
    # trigger (BEFORE INSERT) — see apps/audit/migrations — not here.
    return AuditEvent.objects.create(
        tenant=tenant,
        case=case,
        actor=str(actor_text or "system"),
        action=action_value,
        detail=detail or entity_type or action,
        reason_category_id=reason_category,
        reason_notes=reason_notes,
    )
