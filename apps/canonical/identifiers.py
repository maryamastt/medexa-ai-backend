"""Tokenize / mask / hash. Lookup never decrypts (API Spec §4.5, LLD §7.2)."""

from __future__ import annotations

import re
from typing import Mapping

from apps.canonical.constants import (
    CODE_DOMAIN_RULE,
    EMIRATES_ID_TYPE,
    IDENTIFIER_TYPES,
)
from apps.canonical.errors import CanonicalValidationError, Issue
from apps.common.encryption import hash_value

EMIRATES_ID_RE = re.compile(r"^784-\d{4}-\d{7}-\d$")


def normalize_emirates_id(value: str) -> str:
    compact = re.sub(r"[\s]", "", (value or "").strip())
    if re.fullmatch(r"784\d{12}", compact):
        return f"{compact[:3]}-{compact[3:7]}-{compact[7:14]}-{compact[14]}"
    return compact


class DefaultIdentifierService:
    def tokenize(self, *, tenant_id: str, id_type: str, value: str) -> Mapping[str, str]:
        if id_type not in IDENTIFIER_TYPES:
            raise CanonicalValidationError(
                issues=[
                    Issue(
                        path="identifiers.type",
                        issue="unknown_type",
                        value=id_type,
                    )
                ]
            )
        normalized = (
            normalize_emirates_id(value) if id_type == EMIRATES_ID_TYPE else value.strip()
        )
        if id_type == EMIRATES_ID_TYPE and not EMIRATES_ID_RE.match(normalized):
            raise CanonicalValidationError(
                issues=[
                    Issue(
                        path="identifiers[EMIRATES_ID]",
                        issue="format",
                        http_status=422,
                        code=CODE_DOMAIN_RULE,
                    )
                ]
            )
        token_material = f"{tenant_id}|{id_type}|{normalized}"
        digest = hash_value(token_material)
        return {
            "type": id_type,
            "token": f"tok_{digest[:16]}",
            "masked": self.mask(id_type, normalized),
        }

    def lookup_hash(self, value: str) -> str:
        normalized = normalize_emirates_id(value)
        if EMIRATES_ID_RE.match(normalized):
            return hash_value(normalized)
        return hash_value(value.strip())

    def mask(self, id_type: str, value: str) -> str:
        if id_type == EMIRATES_ID_TYPE:
            normalized = normalize_emirates_id(value)
            if not EMIRATES_ID_RE.match(normalized):
                return "784-****-*******-*"
            # 784-YYYY-NNNNNNN-C → 784-****-***NNNN-C  (API Spec example shape)
            body = normalized.split("-")[2]
            check = normalized.split("-")[3]
            return f"784-****-***{body[-4:]}-{check}"
        if len(value) <= 4:
            return "****"
        return f"****{value[-4:]}"