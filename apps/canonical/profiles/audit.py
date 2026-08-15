"""WP-39 AuditEvent + WP-40 Provenance FHIR builders."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any
from uuid import uuid4

from apps.canonical.constants import PROFILE_VERSION


def _now_iso() -> str:
    return (
        datetime.now(timezone.utc)
        .replace(microsecond=0)
        .isoformat()
        .replace("+00:00", "Z")
    )


def build_audit_event_fhir(
    *,
    action: str,
    outcome: str = "0",
    agent_name: str,
    entity_type: str,
    entity_fhir_id: str,
    detail: str | None = None,
    source_site: str = "medexa-canonical",
    fhir_id: str | None = None,
    recorded: str | None = None,
    correlation_id: str | None = None,
) -> dict[str, Any]:
    """
    WP-39: actor + action + target + outcome + timestamp.
    outcome: '0' success; non-zero for quarantine / failure.
    """
    aid = fhir_id or str(uuid4())
    fhir_action = {
        "Canonical Put": "C",
        "Resource Quarantined": "E",
        "create": "C",
        "read": "R",
        "update": "U",
        "delete": "D",
        "C": "C",
        "R": "R",
        "U": "U",
        "D": "D",
        "E": "E",
    }.get(action, "E")

    resource: dict[str, Any] = {
        "resourceType": "AuditEvent",
        "id": aid,
        "meta": {
            "profile": [
                f"https://medexa.ae/fhir/StructureDefinition/AuditEvent|{PROFILE_VERSION}"
            ]
        },
        "type": {
            "system": "http://terminology.hl7.org/CodeSystem/audit-event-type",
            "code": "rest",
            "display": "RESTful Operation",
        },
        "action": fhir_action,
        "recorded": recorded or _now_iso(),
        "outcome": outcome,
        "agent": [
            {
                "who": {"display": agent_name},
                "requestor": True,
                "name": agent_name,
            }
        ],
        "source": {
            "site": source_site,
            "observer": {"display": source_site},
        },
        "entity": [
            {
                "what": {
                    "reference": f"{entity_type}/{entity_fhir_id}",
                    "type": entity_type,
                },
                "type": {
                    "system": "http://terminology.hl7.org/CodeSystem/audit-entity-type",
                    "code": "2",
                    "display": "System Object",
                },
            }
        ],
        "extension": [
            {
                "url": "https://medexa.ae/fhir/StructureDefinition/medexa-action",
                "valueString": action,
            }
        ],
    }
    if detail:
        resource["outcomeDesc"] = detail
        resource["extension"].append(
            {
                "url": "https://medexa.ae/fhir/StructureDefinition/audit-detail",
                "valueString": detail,
            }
        )
    if correlation_id:
        resource["extension"].append(
            {
                "url": "https://medexa.ae/fhir/StructureDefinition/correlation-id",
                "valueString": correlation_id,
            }
        )
    return resource


def build_provenance_fhir(
    *,
    target_type: str,
    target_fhir_id: str,
    source: str,
    deciding_agent: str,
    rule_ids: list[str] | None = None,
    model_invocation_id: str | None = None,
    recorded: str | None = None,
    fhir_id: str | None = None,
) -> dict[str, Any]:
    """
    WP-40: reconstructable lineage — rules decide; model may only explain.
    """
    pid = fhir_id or str(uuid4())
    agents: list[dict[str, Any]] = [
        {
            "type": {
                "coding": [
                    {
                        "system": "http://terminology.hl7.org/CodeSystem/provenance-participant-type",
                        "code": "author",
                    }
                ]
            },
            "who": {"display": deciding_agent},
            "extension": [
                {
                    "url": "https://medexa.ae/fhir/StructureDefinition/deciding-agent",
                    "valueString": deciding_agent,
                }
            ],
        }
    ]
    if rule_ids:
        agents.append(
            {
                "type": {
                    "coding": [
                        {
                            "system": "http://terminology.hl7.org/CodeSystem/provenance-participant-type",
                            "code": "verifier",
                        }
                    ]
                },
                "who": {"display": "rules-engine"},
                "extension": [
                    {
                        "url": "https://medexa.ae/fhir/StructureDefinition/rule-ids",
                        "valueString": ",".join(rule_ids),
                    }
                ],
            }
        )
    if model_invocation_id:
        agents.append(
            {
                "type": {
                    "coding": [
                        {
                            "system": "http://terminology.hl7.org/CodeSystem/provenance-participant-type",
                            "code": "informer",
                        }
                    ]
                },
                "who": {"display": "model"},
                "extension": [
                    {
                        "url": "https://medexa.ae/fhir/StructureDefinition/model-invocation-id",
                        "valueString": str(model_invocation_id),
                    }
                ],
            }
        )

    return {
        "resourceType": "Provenance",
        "id": pid,
        "meta": {
            "profile": [
                f"https://medexa.ae/fhir/StructureDefinition/Provenance|{PROFILE_VERSION}"
            ]
        },
        "target": [{"reference": f"{target_type}/{target_fhir_id}"}],
        "recorded": recorded or _now_iso(),
        "activity": {
            "coding": [
                {
                    "system": "http://terminology.hl7.org/CodeSystem/v3-DataOperation",
                    "code": "CREATE",
                }
            ]
        },
        "agent": agents,
        "entity": [
            {
                "role": "source",
                "what": {"display": source},
            }
        ],
        "extension": [
            {
                "url": "https://medexa.ae/fhir/StructureDefinition/source",
                "valueString": source,
            },
            {
                "url": "https://medexa.ae/fhir/StructureDefinition/deciding-agent",
                "valueString": deciding_agent,
            },
        ],
    }
