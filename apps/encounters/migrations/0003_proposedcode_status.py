# Generated manually for ALP-64

from django.db import migrations, models


def backfill_proposed_status(apps, schema_editor):
    """Ensure every existing ProposedCode row has status=proposed."""
    ProposedCode = apps.get_model("encounters", "ProposedCode")
    ProposedCode.objects.all().update(status="proposed")


def noop(apps, schema_editor):
    pass


class Migration(migrations.Migration):

    dependencies = [
        ("encounters", "0002_unify_ambient_onto_medexa"),
    ]

    operations = [
        migrations.AddField(
            model_name="proposedcode",
            name="status",
            field=models.CharField(
                choices=[
                    ("proposed", "Proposed"),
                    ("confirmed", "Confirmed"),
                    ("rejected", "Rejected"),
                ],
                default="proposed",
                max_length=32,
            ),
        ),
        migrations.RunPython(backfill_proposed_status, noop),
    ]
