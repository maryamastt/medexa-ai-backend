"""
Central logging service. Every other service imports and calls `log()`
after any state-changing action. Keeping this in one place means the
list of "important actions" lives in one file, not scattered everywhere.
"""

from .models import AuditLog


def log(action: str, actor: str = "system", encounter_id=None, details: dict | None = None) -> AuditLog:
    return AuditLog.objects.create(
        action=action,
        actor=actor,
        encounter_id=encounter_id,
        details=details or {},
    )
