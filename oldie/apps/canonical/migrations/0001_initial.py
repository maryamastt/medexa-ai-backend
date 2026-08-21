# Generated manually for Group D WP-41 quarantine table.

import uuid

import django.db.models.deletion
from django.db import migrations, models


class Migration(migrations.Migration):

    initial = True

    dependencies = [
        ("accounts", "0001_initial"),
    ]

    operations = [
        migrations.CreateModel(
            name="QuarantinedResource",
            fields=[
                (
                    "id",
                    models.UUIDField(
                        default=uuid.uuid4,
                        editable=False,
                        primary_key=True,
                        serialize=False,
                    ),
                ),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("updated_at", models.DateTimeField(auto_now=True)),
                ("deleted_at", models.DateTimeField(blank=True, null=True)),
                (
                    "created_by",
                    models.CharField(blank=True, default="", max_length=128),
                ),
                (
                    "updated_by",
                    models.CharField(blank=True, default="", max_length=128),
                ),
                ("resource_type", models.TextField()),
                ("issues", models.JSONField(default=list)),
                ("payload", models.JSONField(default=dict)),
                ("profile_version", models.TextField()),
                (
                    "tenant",
                    models.ForeignKey(
                        db_column="tenant_id",
                        on_delete=django.db.models.deletion.CASCADE,
                        related_name="%(class)ss",
                        to="accounts.tenant",
                    ),
                ),
            ],
            options={
                "db_table": "canonical_quarantine",
            },
        ),
        migrations.AddIndex(
            model_name="quarantinedresource",
            index=models.Index(
                fields=["tenant", "resource_type", "-created_at"],
                name="canonical_q_tenant__idx",
            ),
        ),
    ]
