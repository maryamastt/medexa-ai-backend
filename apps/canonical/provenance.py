from __future__ import annotations

from uuid import UUID

from apps.canonical.lineage import assert_decision_split


class MemoryProvenanceWriter:
    def __init__(self) -> None:
        self.rows: list[dict] = []

    def record(
        self,
        *,
        tenant_id: UUID,
        resource_type: str,
        resource_id: UUID,
        source: str,
        deciding_agent: str,
        rule_ids: list[str],
        model_invocation_id: UUID | None,
    ) -> None:
        assert_decision_split(
            deciding_agent=deciding_agent,
            rule_ids=rule_ids,
            model_invocation_id=model_invocation_id,
            resource_type=resource_type,
        )
        self.rows.append(
            {
                "tenant_id": tenant_id,
                "resource_type": resource_type,
                "resource_id": resource_id,
                "source": source,
                "agent": deciding_agent,
                "rule_ids": list(rule_ids),
                "model_invocation_id": model_invocation_id,
            }
        )


class DjangoProvenanceWriter:
    def record(
        self,
        *,
        tenant_id: UUID,
        resource_type: str,
        resource_id: UUID,
        source: str,
        deciding_agent: str,
        rule_ids: list[str],
        model_invocation_id: UUID | None,
    ) -> None:
        from apps.audit.models import Provenance

        assert_decision_split(
            deciding_agent=deciding_agent,
            rule_ids=rule_ids,
            model_invocation_id=model_invocation_id,
            resource_type=resource_type,
        )
        Provenance.objects.create(
            tenant_id=tenant_id,
            resource_type=resource_type,
            resource_id=resource_id,
            source=source,
            agent=deciding_agent,
            rule_ids=list(rule_ids),
            model_invocation_id=model_invocation_id,
        )