# Generated manually for Claim.Status.PENDING_HUMAN_REVIEW

from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("claims", "0002_initial"),
    ]

    operations = [
        migrations.AlterField(
            model_name="claim",
            name="status",
            field=models.CharField(
                choices=[
                    ("draft", "Draft"),
                    ("codes_attested", "Codes Attested"),
                    ("eligibility_pending", "Eligibility Pending"),
                    ("eligibility_done", "Eligibility Done"),
                    ("preauth_pending", "Pre-Auth Pending"),
                    ("preauth_done", "Pre-Auth Done"),
                    ("pending_human_review", "Pending Human Review"),
                    ("under_review", "Under Review"),
                    ("approved", "Approved"),
                    ("rejected", "Rejected"),
                    ("escalated", "Escalated"),
                    ("submitted", "Submitted"),
                    ("settled", "Settled"),
                    ("denied", "Denied"),
                ],
                default="draft",
                max_length=32,
            ),
        ),
    ]
