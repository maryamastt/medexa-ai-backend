"""Seed the 8 canonical WP-66 resolution_category rows (LLD §3.3.10 / §3.6)."""
from __future__ import annotations

from django.db import migrations

CATEGORIES = [
    ("agent-gap", "Agent gap", True, 0),
    ("new-payer-rule", "New payer rule", True, 1),
    ("provider-workflow-issue", "Provider workflow issue", False, 2),
    ("coding-data-issue", "Coding data issue", False, 3),
    ("missing-document-issue", "Missing document issue", False, 4),
    ("human-reviewer-correction", "Human reviewer correction", False, 5),
    ("payer-clearinghouse-ambiguity", "Payer/clearinghouse ambiguity", False, 6),
    ("no-action-required", "No action required", False, 7),
]


def seed(apps, schema_editor):
    ResolutionCategory = apps.get_model("rules", "ResolutionCategory")
    ResolutionCategory.objects.bulk_create(
        [
            ResolutionCategory(
                key=key, label=label, rules_engine_change=changes, sort_order=order
            )
            for key, label, changes, order in CATEGORIES
        ],
        ignore_conflicts=True,
    )


def unseed(apps, schema_editor):
    ResolutionCategory = apps.get_model("rules", "ResolutionCategory")
    ResolutionCategory.objects.filter(
        key__in=[key for key, *_ in CATEGORIES]
    ).delete()


class Migration(migrations.Migration):
    dependencies = [
        ("rules", "0001_initial"),
    ]

    operations = [
        migrations.RunPython(seed, unseed),
    ]
