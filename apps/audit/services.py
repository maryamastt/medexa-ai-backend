from apps.accounts.models import User
from apps.audit.models import AuditEvent


def log_event(
    *,
    action: str,
    entity_type: str,
    entity_id: str = "",
    organization=None,
    actor: User | None = None,
    actor_type: str = "user",
    claim_id: str = "",
    payload: dict | None = None,
    encounter=None,
) -> AuditEvent:
    """Append-only audit helper used by mutating endpoints."""
    kwargs = {
        "organization": organization,
        "actor": actor,
        "actor_type": actor_type,
        "action": action,
        "entity_type": entity_type,
        "entity_id": str(entity_id) if entity_id else "",
        "claim_id": claim_id or "",
        "payload": payload or {},
    }
    # Master AuditEvent dropped encounter FK; ignore if absent.
    if encounter is not None and any(
        f.name == "encounter" for f in AuditEvent._meta.get_fields()
    ):
        kwargs["encounter"] = encounter
    return AuditEvent.objects.create(**kwargs)
