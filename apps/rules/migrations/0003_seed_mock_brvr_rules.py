"""
WP-72 — seed a handful of `local=True` (non-authoritative) BrvrRule rows so
the pre-submission scrub engine (apps/claim_submission/scrub.py) has
something to check against before the real eClaimLink BRVR register
(`eClaimLink BRVR Release 18 Apr 2022.xlsx`, ECL-VR-001...194 — LLD §3.9.4
p.75) is imported.

See apps/claim_submission/MOCK-DATA-LEDGER.md item #2: these three rule ids
(and only these three) are the ones apps/claim_submission/scrub.py has a
Python check function for — not a verified extract of the real
`eClaimLink BRVR Release 18 Apr 2022.xlsx` register. `local=True` marks them
as non-authoritative so they are never confused with a real import; a
follow-up migration can delete `local=True` rows wholesale once the real
register lands, with zero risk of also deleting real data.

`rule` below is copied **verbatim** from the actual
`Mock BRVR Error Fixtures (WP-72).json` fixture file (not paraphrased) —
LLD §3.3.10 p.42 defines `brvr_rule.rule` as "the validation rule text,
verbatim", and the API Specification §5.7 p.61 defines `ScrubFinding.message`
as "the register's rule text, quoted verbatim". This is the one column that
directly becomes the wire-format `message` at scrub time
(`apps/claim_submission/scrub.py` reads it live rather than hardcoding its
own copy).
"""
from __future__ import annotations

from django.db import migrations

MOCK_BRVR_RULES = [
    {
        "ecl_vr_id": "ECL-VR-017",
        "object": "Diagnosis",
        "element": "Type",
        "rule": "A claim must have exactly one Principal Diagnosis.",
        "transactions": ["Claim.Submission"],
    },
    {
        "ecl_vr_id": "ECL-VR-014",
        "object": "Claim",
        "element": "Gross",
        "rule": "Gross amount must be greater than or equal to PatientShare + Net.",
        "transactions": ["Claim.Submission"],
    },
    {
        "ecl_vr_id": "ECL-VR-043",
        "object": "Activity",
        "element": "Clinician",
        "rule": "Clinician ID must be a valid DHA license format.",
        "transactions": ["Claim.Submission"],
    },
]


def seed(apps, schema_editor):
    BrvrRule = apps.get_model("rules", "BrvrRule")
    BrvrRule.objects.bulk_create(
        [BrvrRule(local=True, **row) for row in MOCK_BRVR_RULES],
        ignore_conflicts=True,
    )


def unseed(apps, schema_editor):
    BrvrRule = apps.get_model("rules", "BrvrRule")
    BrvrRule.objects.filter(
        ecl_vr_id__in=[row["ecl_vr_id"] for row in MOCK_BRVR_RULES], local=True
    ).delete()


class Migration(migrations.Migration):
    dependencies = [
        ("rules", "0002_seed_resolution_categories"),
    ]

    operations = [
        migrations.RunPython(seed, unseed),
    ]
