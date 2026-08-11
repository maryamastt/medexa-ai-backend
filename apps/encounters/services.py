"""Encounter services stub — ProposedCode/AttestedCode removed."""

from __future__ import annotations

from apps.encounters.models import Encounter


def propose_codes(encounter: Encounter, codes: list[dict], facts=None, request=None, *, replace: bool = False):
    raise NotImplementedError("ProposedCode removed — use ServiceOrder / Diagnosis")


def attest_codes(encounter: Encounter, items: list[dict], request=None):
    raise NotImplementedError("AttestedCode removed — use ServiceOrder / Diagnosis")
