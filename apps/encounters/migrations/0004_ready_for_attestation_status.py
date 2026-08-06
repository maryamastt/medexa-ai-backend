# Generated manually for READY_FOR_ATTESTATION status (and drop unused completed).

from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("encounters", "0003_proposedcode_status"),
    ]

    operations = [
        migrations.AlterField(
            model_name="encounter",
            name="status",
            field=models.CharField(
                choices=[
                    ("scheduled", "Scheduled"),
                    ("in_progress", "In Progress"),
                    ("transcribed", "Transcribed"),
                    ("ready_for_attestation", "Ready for Attestation"),
                    ("codes_proposed", "Codes Proposed"),
                    ("attested", "Attested"),
                    ("claim_generated", "Claim Generated"),
                    ("cancelled", "Cancelled"),
                ],
                default="scheduled",
                max_length=32,
            ),
        ),
    ]
