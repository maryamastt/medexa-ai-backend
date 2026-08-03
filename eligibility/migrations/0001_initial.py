import uuid

from django.db import migrations, models


class Migration(migrations.Migration):
    initial = True

    dependencies = []

    operations = [
        migrations.CreateModel(
            name="AgentDecision",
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
                (
                    "request_id",
                    models.UUIDField(default=uuid.uuid4, editable=False, unique=True),
                ),
                ("claim_id", models.CharField(db_index=True, max_length=100)),
                ("encounter_id", models.CharField(db_index=True, max_length=100)),
                (
                    "agent_name",
                    models.CharField(default="Eligibility Agent", max_length=80),
                ),
                ("decision", models.CharField(max_length=32)),
                ("resulting_claim_status", models.CharField(max_length=64)),
                ("applied_rules", models.JSONField(default=list)),
                ("requires_human_review", models.BooleanField(default=False)),
                ("next_action", models.CharField(max_length=64)),
                ("created_at", models.DateTimeField(auto_now_add=True)),
            ],
            options={"ordering": ["-created_at"]},
        ),
        migrations.CreateModel(
            name="AuditEvent",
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
                ("event_type", models.CharField(max_length=100)),
                ("request_id", models.UUIDField(db_index=True)),
                ("claim_id", models.CharField(db_index=True, max_length=100)),
                ("encounter_id", models.CharField(db_index=True, max_length=100)),
                ("previous_status", models.CharField(blank=True, max_length=64)),
                ("new_status", models.CharField(max_length=64)),
                ("result", models.CharField(max_length=32)),
                ("mock_scenario", models.CharField(max_length=64)),
                ("timestamp", models.DateTimeField(auto_now_add=True)),
                ("sanitized_metadata", models.JSONField(default=dict)),
            ],
            options={"ordering": ["-timestamp"]},
        ),
    ]
