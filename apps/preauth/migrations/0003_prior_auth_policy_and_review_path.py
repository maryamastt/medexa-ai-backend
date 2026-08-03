# Generated manually for PriorAuthPolicy + PreAuthRequest aggregate fields

import django.db.models.deletion
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("claims", "0002_initial"),
        ("preauth", "0002_cite_fields_help_text"),
    ]

    operations = [
        migrations.CreateModel(
            name="PriorAuthPolicy",
            fields=[
                (
                    "id",
                    models.BigAutoField(
                        auto_created=True,
                        primary_key=True,
                        serialize=False,
                        verbose_name="ID",
                    ),
                ),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("updated_at", models.DateTimeField(auto_now=True)),
                ("cpt_code", models.CharField(db_index=True, max_length=32)),
                (
                    "pre_auth_required",
                    models.CharField(
                        choices=[
                            ("required", "Required"),
                            ("not_required", "Not Required"),
                            ("conditional", "Conditional"),
                            ("enable_to_determine", "Enable To Determine"),
                        ],
                        max_length=32,
                        verbose_name="Pre-Auth Required",
                    ),
                ),
                ("is_active", models.BooleanField(default=True)),
                (
                    "payer",
                    models.ForeignKey(
                        blank=True,
                        null=True,
                        on_delete=django.db.models.deletion.CASCADE,
                        related_name="prior_auth_policies",
                        to="claims.payer",
                    ),
                ),
            ],
            options={
                "db_table": "prior_auth_policies",
            },
        ),
        migrations.AddField(
            model_name="preauthrequest",
            name="aggregate_action",
            field=models.CharField(
                blank=True,
                choices=[
                    ("APPROVE", "Approve"),
                    ("FLAG", "Flag"),
                    ("BLOCK", "Block"),
                ],
                default="",
                max_length=16,
            ),
        ),
        migrations.AddField(
            model_name="preauthrequest",
            name="policy_pre_auth_required",
            field=models.CharField(
                blank=True,
                default="",
                help_text="Snapshot of PriorAuthPolicy resolution for this run.",
                max_length=32,
            ),
        ),
        migrations.AddField(
            model_name="preauthrequest",
            name="score_factors",
            field=models.JSONField(blank=True, default=list),
        ),
        migrations.AddConstraint(
            model_name="priorauthpolicy",
            constraint=models.UniqueConstraint(
                condition=models.Q(("payer__isnull", False)),
                fields=("payer", "cpt_code"),
                name="uniq_prior_auth_policy_payer_cpt",
            ),
        ),
        migrations.AddConstraint(
            model_name="priorauthpolicy",
            constraint=models.UniqueConstraint(
                condition=models.Q(("payer__isnull", True)),
                fields=("cpt_code",),
                name="uniq_prior_auth_policy_global_cpt",
            ),
        ),
    ]
