"""
Load the verified public pre-auth baseline into Group K tables.

LLD §3.3.10: the live catalogue is Postgres (`rule`, `admission_rule`,
`regulatory_rule`, `brvr_rule`, `rule_version`). These JSON files are the
git-reviewable seed (same idea as WP-66's resolution_category data
migration) — not a second runtime store agents read.

Idempotent upsert by natural key (code / key / ecl_vr_id) with tenant NULL
= Medexa-global (LLD: global rows readable by all tenants). Re-running
updates provenance/text; it does not duplicate rows.

Authoring conflict detection (conflicts.py) keys on payer × workflow_step
and ignores `scope`. A real payer catalogue has many Active rules for the
same payer and step, discriminated by `condition`. This loader therefore
does not call validate_no_conflicts(); it does call validate_condition().
"""
from __future__ import annotations

import json
from dataclasses import dataclass, field
from datetime import date
from pathlib import Path
from typing import Any

from django.db import transaction
from django.utils import timezone

from apps.common.enums import RuleLayerOutcome, RuleSource, RuleStatus, WorkflowStep
from apps.rules.conditions import validate_condition
from apps.rules.models import AdmissionRule, BrvrRule, RegulatoryRule, Rule, RuleVersion

FIXTURE_DIR = Path(__file__).resolve().parent / "fixtures" / "baseline_v1"

_REJECTED = frozenset(
    {
        "REJECTED_DEMO",
        "PRIVATE_SOURCE_REQUIRED",
        "CONFLICTING_SOURCE",
    }
)


@dataclass(frozen=True, slots=True)
class SeedReport:
    created: dict[str, int] = field(default_factory=dict)
    updated: dict[str, int] = field(default_factory=dict)
    skipped: dict[str, int] = field(default_factory=dict)

    def bump(self, table: str, kind: str) -> None:
        target = getattr(self, kind)
        target[table] = target.get(table, 0) + 1


def load_json(name: str) -> Any:
    path = FIXTURE_DIR / name
    return json.loads(path.read_text(encoding="utf-8"))


def catalog_meta() -> dict[str, Any]:
    return load_json("catalog.json")


def _assert_allowed_status(row: dict[str, Any]) -> None:
    flag = row.get("baseline_status") or ""
    if flag in _REJECTED:
        raise ValueError(
            f"{row.get('code') or row.get('key') or row.get('ecl_vr_id')}: "
            f"{flag} must not be seeded (PDF §9 / §13)"
        )


def apply_baseline(*, dry_run: bool = False, actor: str | None = None) -> SeedReport:
    """
    Upsert every baseline fixture. dry_run validates JSON + conditions only.
    """
    meta = catalog_meta()
    actor = actor or str(meta.get("actor") or "baseline-v1.0-seed")
    ruleset_version = str(meta.get("ruleset_version") or "2026.08-public")
    report = SeedReport()

    rules = load_json("rules.json")
    admissions = load_json("admission_rules.json")
    regulatory = load_json("regulatory_rules.json")
    brvr = load_json("brvr_rules.json")

    for row in rules:
        _assert_allowed_status(row)
        validate_condition(row.get("condition") or "")
    for row in admissions:
        _assert_allowed_status(row)
        validate_condition(row.get("condition") or "")
    for row in regulatory:
        _assert_allowed_status(row)
    for row in brvr:
        _assert_allowed_status(row)

    if dry_run:
        report.created["rule"] = len(rules)
        report.created["admission_rule"] = len(admissions)
        report.created["regulatory_rule"] = len(regulatory)
        report.created["brvr_rule"] = len(brvr)
        return report

    with transaction.atomic():
        for row in rules:
            _upsert_rule(row, actor=actor, ruleset_version=ruleset_version, report=report)
        for row in admissions:
            _upsert_admission(row, actor=actor, report=report)
        for row in regulatory:
            _upsert_regulatory(row, report=report)
        for row in brvr:
            _upsert_brvr(row, report=report)
    return report


def _global_rule(code: str) -> Rule | None:
    return Rule.objects.filter(
        code=code, tenant__isnull=True, deleted_at__isnull=True
    ).first()


def _upsert_rule(
    row: dict[str, Any],
    *,
    actor: str,
    ruleset_version: str,
    report: SeedReport,
) -> None:
    status = row["status"]
    if status not in RuleStatus.values:
        raise ValueError(f"{row['code']}: invalid status {status!r}")

    defaults = {
        "source": RuleSource.MEDEXA,
        "payer": row.get("payer") or None,
        "workflow_step": row.get("workflow_step") or WorkflowStep.PRE_AUTHORIZATION,
        "scope": row["scope"],
        "condition": row.get("condition") or "",
        "handling": row["handling"],
        "provenance": row["provenance"],
        "status": status,
        "effective_from": date.fromisoformat("2026-08-10"),
        "updated_by": actor,
    }
    existing = _global_rule(row["code"])
    if existing is None:
        rule = Rule.objects.create(code=row["code"], tenant=None, created_by=actor, **defaults)
        report.bump("rule", "created")
    else:
        for key, value in defaults.items():
            setattr(existing, key, value)
        existing.save()
        rule = existing
        report.bump("rule", "updated")

    if status == RuleStatus.ACTIVE:
        _ensure_version(rule, row, actor=actor, ruleset_version=ruleset_version)


def _ensure_version(
    rule: Rule, row: dict[str, Any], *, actor: str, ruleset_version: str
) -> None:
    if rule.versions.exists():
        return
    outcome = row.get("outcome") or RuleLayerOutcome.WARNING
    RuleVersion.objects.create(
        rule=rule,
        version=1,
        ruleset_version=ruleset_version,
        effective_date=rule.effective_from or timezone.localdate(),
        condition=rule.condition,
        outcome=outcome,
        reason_code=row.get("reason_code") or "",
        text=rule.handling,
        published_by=actor,
    )


def _upsert_admission(row: dict[str, Any], *, actor: str, report: SeedReport) -> None:
    defaults = {
        "payer": row["payer"],
        "scope": row["scope"],
        "condition": row.get("condition") or "",
        "handling": row["handling"],
        "provenance": row["provenance"],
        "status": row["status"],
        "updated_by": actor,
    }
    existing = AdmissionRule.objects.filter(
        code=row["code"], tenant__isnull=True
    ).first()
    if existing is None:
        AdmissionRule.objects.create(
            code=row["code"], tenant=None, created_by=actor, **defaults
        )
        report.bump("admission_rule", "created")
        return
    for key, value in defaults.items():
        setattr(existing, key, value)
    existing.save()
    report.bump("admission_rule", "updated")


def _upsert_regulatory(row: dict[str, Any], report: SeedReport) -> None:
    defaults = {
        "category": row["category"],
        "title": row["title"],
        "short_label": row.get("short_label"),
        "citation": row["citation"],
        "summary": row["summary"],
        "full_text": row["full_text"],
        "deadline_days": row.get("deadline_days"),
        "stages": row.get("stages"),
        "penalty_aed": row.get("penalty_aed"),
        "penalty_note": row.get("penalty_note"),
        "authority": row["authority"],
        "custom": bool(row.get("custom", False)),
    }
    obj, created = RegulatoryRule.objects.update_or_create(
        key=row["key"], defaults=defaults
    )
    report.bump("regulatory_rule", "created" if created else "updated")


def _upsert_brvr(row: dict[str, Any], report: SeedReport) -> None:
    defaults = {
        "object": row["object"],
        "element": row["element"],
        "rule": row["rule"],
        "transactions": row.get("transactions") or [],
        "local": bool(row.get("local", False)),
    }
    obj, created = BrvrRule.objects.update_or_create(
        ecl_vr_id=row["ecl_vr_id"], defaults=defaults
    )
    report.bump("brvr_rule", "created" if created else "updated")
