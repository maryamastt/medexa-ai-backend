"""Learned rules stub — HumanReview removed; keep importable helpers."""

from __future__ import annotations

import hashlib


def build_scenario_key(
    *,
    organization_id,
    payer_id,
    workflow_step: str | None,
    agent_decision: str,
    correction_category: str,
    code: str | None = None,
    human_decision: str | None = None,
) -> str:
    return "|".join(
        [
            str(organization_id or 0),
            str(payer_id or 0),
            (workflow_step or "").strip(),
            agent_decision or "",
            correction_category or "",
            (code or "").strip(),
            (human_decision or "").strip(),
        ]
    )


def scenario_key_hash(scenario_key: str) -> str:
    return hashlib.sha256(scenario_key.encode("utf-8")).hexdigest()[:32]


def activate_learned_rule(rule):
    raise ValueError("Learned-rule activate not available after schema rewrite.")


def decline_learned_rule(rule):
    raise ValueError("Learned-rule decline not available after schema rewrite.")


def modify_learned_rule(rule, updates, *, activate: bool = False):
    raise ValueError("Learned-rule modify not available after schema rewrite.")
