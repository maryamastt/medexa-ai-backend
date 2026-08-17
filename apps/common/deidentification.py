import json
import re
from dataclasses import dataclass
from typing import Any, Iterable
from apps.agents.model_gateway import ModelPhiViolation

_PROTECTED_KEYS = {"address", "dateofbirth", "dob", "eid", "email", "emiratesid", "fullname", "memberid", "patientname", "phonenumber", "policyid", "policynumber", "telephone", "tokenmap", "reidentificationmap"}
_EMIRATES_ID = re.compile(r"\b784[-\s]?\d{4}[-\s]?\d{7}[-\s]?\d\b")
_EMAIL = re.compile(r"\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b", re.I)
_PHONE = re.compile(r"(?<!\d)(?:\+?971[\s-]?5\d|05\d)(?:[\s-]?\d){7}(?!\d)")


@dataclass(frozen=True, slots=True)
class DeidentifiedText:
    text: str
    token_map: dict[str, str]


def tokenize_text(text: str, identifiers: Iterable[tuple[str, str]]) -> DeidentifiedText:
    safe, token_map, counts = str(text or ""), {}, {}
    for kind, raw in sorted(((k.upper(), str(v).strip()) for k, v in identifiers if v), key=lambda item: len(item[1]), reverse=True):
        counts[kind] = counts.get(kind, 0) + 1
        token = f"[{kind}_{counts[kind]}]"
        safe, replacements = re.subn(re.escape(raw), token, safe, flags=re.I)
        if replacements:
            token_map[token] = raw
    return DeidentifiedText(safe, token_map)


def assert_outbound_phi_safe(payload: dict[str, Any], *, prohibited_values: Iterable[str] = ()) -> None:
    def inspect(value):
        if isinstance(value, dict):
            for key, nested in value.items():
                normalized = re.sub(r"[^a-z0-9]", "", str(key).lower())
                if normalized in _PROTECTED_KEYS:
                    raise ModelPhiViolation("outbound_payload_contains_protected_field")
                inspect(nested)
        elif isinstance(value, (list, tuple)):
            for nested in value:
                inspect(nested)
        elif isinstance(value, str) and (_EMIRATES_ID.search(value) or _EMAIL.search(value) or _PHONE.search(value)):
            raise ModelPhiViolation("outbound_payload_contains_direct_identifier")
    inspect(payload)
    serialized = json.dumps(payload, sort_keys=True, default=str).casefold()
    if any(str(raw).strip().casefold() in serialized for raw in prohibited_values if str(raw).strip()):
        raise ModelPhiViolation("outbound_payload_contains_prohibited_value")
