"""
Load the global reference dictionaries (dict_cpt, dict_icd10cm, dict_ddc,
dict_irdrg, denial_code — §3.3.13) from the real eClaimLink/DHA registers
already vetted in `frontend/lib/dict/*.ts` and `frontend/lib/dha-denial-codes.ts`.

This is reference/code-set data (the LLD's own §3.6 seed strategy), not demo
data — required so the PROTECT FKs on diagnosis.code, service_line.code,
remit_line.denial_code, denial_case.denial_code etc. don't reject real
transactions against an empty dictionary.

Usage: python manage.py seed_dictionaries
"""
from __future__ import annotations

import re
from pathlib import Path

from django.core.management.base import BaseCommand, CommandError

from apps.claims.models import DenialCode, DictCpt, DictDdc, DictIcd10cm, DictIrdrg

FRONTEND_LIB = Path(__file__).resolve().parents[5] / "frontend" / "lib"

_OBJECT_RE = re.compile(r"\{[^{}]*\}")
_PAIR_RE = re.compile(r'(\w+)\s*:\s*"((?:[^"\\]|\\.)*)"')


def _parse_ts_array(path: Path) -> list[dict[str, str]]:
    text = path.read_text(encoding="utf-8")
    entries = []
    for obj in _OBJECT_RE.findall(text):
        pairs = dict(_PAIR_RE.findall(obj))
        if pairs:
            entries.append({k: v.replace('\\"', '"') for k, v in pairs.items()})
    return entries


class Command(BaseCommand):
    help = "Seed dict_cpt/dict_icd10cm/dict_ddc/dict_irdrg/denial_code from frontend/lib reference data."

    def handle(self, *args, **options):
        if not FRONTEND_LIB.exists():
            raise CommandError(f"frontend/lib not found at {FRONTEND_LIB}")

        self._seed_cpt()
        self._seed_icd10cm()
        self._seed_ddc()
        self._seed_irdrg()
        self._seed_denial_codes()

    def _seed_cpt(self):
        rows = _parse_ts_array(FRONTEND_LIB / "dict" / "cpt.ts")
        objs = [
            DictCpt(code=r["code"], description=r["desc"], group_name=r.get("group") or None)
            for r in rows
        ]
        created = DictCpt.objects.bulk_create(objs, ignore_conflicts=True)
        self.stdout.write(self.style.SUCCESS(f"dict_cpt: {len(created)} rows"))

    def _seed_icd10cm(self):
        rows = _parse_ts_array(FRONTEND_LIB / "dict" / "icd10cm.ts")
        objs = [DictIcd10cm(code=r["code"], description=r["desc"]) for r in rows]
        created = DictIcd10cm.objects.bulk_create(objs, ignore_conflicts=True)
        self.stdout.write(self.style.SUCCESS(f"dict_icd10cm: {len(created)} rows"))

    def _seed_ddc(self):
        rows = _parse_ts_array(FRONTEND_LIB / "dict" / "ddc.ts")
        objs = [
            DictDdc(code=r["code"], description=f'{r["name"]}: {r["strength"]}')
            for r in rows
        ]
        created = DictDdc.objects.bulk_create(objs, ignore_conflicts=True)
        self.stdout.write(self.style.SUCCESS(f"dict_ddc: {len(created)} rows"))

    def _seed_irdrg(self):
        rows = _parse_ts_array(FRONTEND_LIB / "dict" / "irdrg.ts")
        objs = [
            DictIrdrg(code=r["code"], description=r["desc"], kind=r.get("kind") or None)
            for r in rows
        ]
        created = DictIrdrg.objects.bulk_create(objs, ignore_conflicts=True)
        self.stdout.write(self.style.SUCCESS(f"dict_irdrg: {len(created)} rows"))

    def _seed_denial_codes(self):
        rows = _parse_ts_array(FRONTEND_LIB / "dha-denial-codes.ts")
        objs = [
            DenialCode(code=r["code"], description=r["description"], family=r["family"])
            for r in rows
            if "code" in r and "family" in r
        ]
        created = DenialCode.objects.bulk_create(objs, ignore_conflicts=True)
        self.stdout.write(self.style.SUCCESS(f"denial_code: {len(created)} rows"))
