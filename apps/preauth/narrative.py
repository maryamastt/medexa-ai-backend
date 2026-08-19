"""WP-66 ΓÇö Medical-necessity narrative: explain only (HLD: LLM never decides)."""

from __future__ import annotations

import json
import urllib.error
import urllib.request
from uuid import uuid4

from django.conf import settings

from apps.common.enums import AgentKind, ModelId
from apps.preauth.types import (
    ClinicalSnapshot,
    NarrativeResult,
    RuleLayerBundle,
    ScoreResult,
    Step1Result,
)


def build_deterministic_narrative(
    *,
    snapshot: ClinicalSnapshot,
    step1: Step1Result,
    rules: RuleLayerBundle,
    score: ScoreResult,
) -> NarrativeResult:
    """
    Offline / fail-open explainer: templates + cited rule codes.
    Production may swap NarrativePort ΓåÆ Bedrock; interim: Groq explain-only.
    """
    cites = [c.code for c in rules.citations[:5]]
    cite_txt = ", ".join(cites) if cites else "none"
    text = (
        f"Pre-auth assessment for {snapshot.service_code} "
        f"({snapshot.service_label}) under payer {snapshot.payer_code or 'UNKNOWN'}. "
        f"Step-1 requirement={step1.requirement} ({step1.reason}). "
        f"Rule-layer overall={rules.overall_outcome}; citations=[{cite_txt}]. "
        f"Advisory approvalLikelihood={score.approval_likelihood}% "
        f"(R={score.readiness}, P={score.payer_approval_rate}). "
        f"This narrative explains the deterministic rule outcome; it does not decide."
    )
    excerpts = tuple(f"{c.code}: {c.text[:160]}" for c in rules.citations[:3])
    return NarrativeResult(
        text=text,
        unavailable=False,
        model_invocation_id=None,
        cited_excerpts=excerpts,
    )


def _groq_explain(
    *,
    snapshot: ClinicalSnapshot,
    step1: Step1Result,
    rules: RuleLayerBundle,
    score: ScoreResult,
    fallback: NarrativeResult,
) -> NarrativeResult:
    """Call Groq Chat Completions. Fail-open to deterministic text. Never change axes."""
    api_key = (getattr(settings, "GROQ_API_KEY", None) or "").strip()
    if not api_key:
        return fallback

    model = getattr(settings, "GROQ_MODEL", None) or "allam-2-7b"
    cites = [
        {"code": c.code, "layer": c.layer, "outcome": c.outcome, "text": c.text[:240]}
        for c in rules.citations[:8]
    ]
    system = (
        "You are the Medexa Pre-Auth explanation plane. "
        "Explain a deterministic prior-authorization assessment for a UAE RCM reviewer. "
        "You MUST NOT change, invent, or contradict the requirement, recommendation, "
        "rule outcomes, or missing documents. Rules decide; you only explain. "
        "CRITICAL INSTRUCTION: You MUST explicitly cite the specific rule codes (e.g. [Rule ECL-VR-001], [Rule MED-001]) from the provided citations in your narrative to justify the outcome. "
        "Write 2-4 short paragraphs in plain clinical English."
    )
    user = {
        "serviceCode": snapshot.service_code,
        "serviceLabel": snapshot.service_label,
        "payerCode": snapshot.payer_code,
        "requirement": step1.requirement,
        "requirementReason": step1.reason,
        "policyRef": step1.policy_ref,
        "requiredDocs": list(step1.required_docs),
        "ruleOverall": rules.overall_outcome,
        "citations": cites,
        "approvalLikelihood": score.approval_likelihood,
        "readiness": score.readiness,
        "topFactors": list(score.top_factors)[:6],
    }

    from apps.common.deidentification import tokenize_text, assert_outbound_phi_safe

    identifiers = []
    if snapshot.patient_id:
        from apps.claims.models import Patient
        patient = Patient.objects.filter(id=snapshot.patient_id).first()
        if patient:
            name = patient.get_full_name()
            if name:
                identifiers.append(("PATIENT", name))
            if patient.date_of_birth:
                identifiers.append(("DOB", str(patient.date_of_birth)))
            if patient.contact_email:
                identifiers.append(("EMAIL", patient.contact_email))
            phone = patient.get_contact_phone()
            if phone:
                identifiers.append(("PHONE", phone))
            emirates_id = patient.get_emirates_id()
            if emirates_id:
                identifiers.append(("EMIRATES_ID", emirates_id))
            if patient.mrn:
                identifiers.append(("MRN", patient.mrn))

    raw_payload_str = json.dumps(user, ensure_ascii=False)
    deidentified = tokenize_text(raw_payload_str, identifiers)
    safe_text = deidentified.text

    assert_outbound_phi_safe(json.loads(safe_text))

    payload = {
        "model": model,
        "temperature": 0.2,
        "messages": [
            {"role": "system", "content": system},
            {
                "role": "user",
                "content": (
                    "Explain this pre-auth assessment for HITL review. "
                    "Do not decide approve/deny. Facts:\n"
                    + safe_text
                ),
            },
        ],
    }
    req = urllib.request.Request(
        "https://api.groq.com/openai/v1/chat/completions",
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
            "Accept": "application/json",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=25) as resp:
            body = json.loads(resp.read().decode("utf-8"))
        text = (
            body.get("choices", [{}])[0]
            .get("message", {})
            .get("content", "")
            .strip()
        )
        if not text:
            return NarrativeResult(
                text=fallback.text,
                unavailable=True,
                model_invocation_id=None,
                cited_excerpts=fallback.cited_excerpts,
            )

        for token, raw in deidentified.token_map.items():
            text = text.replace(token, raw)

        return NarrativeResult(
            text=text,
            unavailable=False,
            model_invocation_id=None,
            cited_excerpts=fallback.cited_excerpts,
        )
    except urllib.error.HTTPError as exc:
        # Fail-open: keep deterministic explanation; surface status for ops logs.
        try:
            detail = exc.read().decode("utf-8", errors="replace")[:240]
        except Exception:
            detail = ""
        import logging

        logging.getLogger("medexa.preauth.narrative").warning(
            "groq_narrative_http_error status=%s detail=%s", exc.code, detail
        )
        return NarrativeResult(
            text=fallback.text,
            unavailable=True,
            model_invocation_id=None,
            cited_excerpts=fallback.cited_excerpts,
        )
    except Exception as exc:
        import logging

        logging.getLogger("medexa.preauth.narrative").warning(
            "groq_narrative_failed err=%s", type(exc).__name__
        )
        return NarrativeResult(
            text=fallback.text,
            unavailable=True,
            model_invocation_id=None,
            cited_excerpts=fallback.cited_excerpts,
        )


def explain_with_optional_model_log(
    *,
    tenant_id,
    snapshot: ClinicalSnapshot,
    step1: Step1Result,
    rules: RuleLayerBundle,
    score: ScoreResult,
    correlation_id: str,
    use_model: bool = False,
) -> NarrativeResult:
    """
    Deterministic baseline always available.
    When use_model=True and GROQ_API_KEY is set ΓåÆ Groq explain-only (interim).
    Bedrock/Claude can replace Groq later behind the same NarrativePort.
    On any model failure ΓåÆ fail-open (rules still stand).
    """
    base = build_deterministic_narrative(
        snapshot=snapshot, step1=step1, rules=rules, score=score
    )
    if not use_model:
        return base

    groq_key = (getattr(settings, "GROQ_API_KEY", None) or "").strip()
    if groq_key:
        result = _groq_explain(
            snapshot=snapshot,
            step1=step1,
            rules=rules,
            score=score,
            fallback=base,
        )
        try:
            from apps.agents.models import ModelInvocationLog

            # Log as Claude Haiku slot until ModelId gains a Groq value (no migration now).
            inv = ModelInvocationLog.objects.create(
                tenant_id=tenant_id,
                agent=AgentKind.PREAUTH,
                model=ModelId.CLAUDE_HAIKU,
                prompt_version="preauth-narrative-groq-v1",
                input_tokens=0,
                output_tokens=0,
                cached=False,
                tokenized=True,
                request_ref=f"{correlation_id}|groq",
                guardrail_action="explain_only",
            )
            return NarrativeResult(
                text=result.text,
                unavailable=result.unavailable,
                model_invocation_id=inv.id,
                cited_excerpts=result.cited_excerpts,
            )
        except Exception:
            return result

    # No Groq key: keep deterministic text but still log the explain-only intent.
    try:
        from apps.agents.models import ModelInvocationLog

        inv = ModelInvocationLog.objects.create(
            tenant_id=tenant_id,
            agent=AgentKind.PREAUTH,
            model=ModelId.CLAUDE_HAIKU,
            prompt_version="preauth-narrative-v1-deterministic",
            input_tokens=0,
            output_tokens=0,
            cached=True,
            tokenized=True,
            request_ref=correlation_id,
            guardrail_action="explain_only",
        )
        return NarrativeResult(
            text=base.text,
            unavailable=False,
            model_invocation_id=inv.id,
            cited_excerpts=base.cited_excerpts,
        )
    except Exception:
        return NarrativeResult(
            text=base.text,
            unavailable=True,
            model_invocation_id=None,
            cited_excerpts=base.cited_excerpts,
        )


_ = uuid4
