# Rewrite RuleCitation: bibliographic → agent-run PASS/FAIL (Claim Room)

import django.db.models.deletion
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("agents", "0003_learned_threshold_source_divergence"),
        ("rules", "0005_learned_threshold_source_divergence"),
    ]

    operations = [
        migrations.DeleteModel(name="RuleCitation"),
        migrations.CreateModel(
            name="RuleCitation",
            fields=[
                (
                    "citation_id",
                    models.BigAutoField(primary_key=True, serialize=False),
                ),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("updated_at", models.DateTimeField(auto_now=True)),
                (
                    "result",
                    models.CharField(
                        choices=[("PASS", "Pass"), ("FAIL", "Fail")],
                        max_length=8,
                    ),
                ),
                ("detail", models.TextField(blank=True, default="")),
                (
                    "agent_run",
                    models.ForeignKey(
                        on_delete=django.db.models.deletion.CASCADE,
                        related_name="rule_citations",
                        to="agents.agentrun",
                    ),
                ),
                (
                    "rule",
                    models.ForeignKey(
                        on_delete=django.db.models.deletion.CASCADE,
                        related_name="run_citations",
                        to="rules.rule",
                    ),
                ),
            ],
            options={
                "db_table": "rule_citations",
            },
        ),
        migrations.AddIndex(
            model_name="rulecitation",
            index=models.Index(
                fields=["agent_run", "result"],
                name="rule_citati_agent_r_idx",
            ),
        ),
        migrations.AddIndex(
            model_name="rulecitation",
            index=models.Index(fields=["rule"], name="rule_citati_rule_id_idx"),
        ),
    ]
