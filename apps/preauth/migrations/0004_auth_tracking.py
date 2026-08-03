# Auth tracking fields on PreAuthRequest

from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("preauth", "0003_prior_auth_policy_and_review_path"),
    ]

    operations = [
        migrations.AddField(
            model_name="preauthrequest",
            name="auth_effective_from",
            field=models.DateField(blank=True, null=True),
        ),
        migrations.AddField(
            model_name="preauthrequest",
            name="auth_effective_to",
            field=models.DateField(blank=True, null=True),
        ),
        migrations.AddField(
            model_name="preauthrequest",
            name="auth_id",
            field=models.CharField(blank=True, default="", max_length=128),
        ),
        migrations.AddField(
            model_name="preauthrequest",
            name="auth_status",
            field=models.CharField(
                choices=[
                    ("not_submitted", "Not Submitted"),
                    ("pending", "Pending"),
                    ("acknowledged", "Acknowledged"),
                    ("approved", "Approved"),
                    ("denied", "Denied"),
                    ("partial", "Partial"),
                ],
                default="not_submitted",
                max_length=32,
            ),
        ),
        migrations.AddField(
            model_name="preauthrequest",
            name="authorized_units",
            field=models.DecimalField(
                blank=True, decimal_places=2, max_digits=10, null=True
            ),
        ),
        migrations.AddField(
            model_name="preauthrequest",
            name="submission_channel",
            field=models.CharField(
                blank=True,
                choices=[("stub", "Stub"), ("manual", "Manual")],
                default="",
                max_length=16,
            ),
        ),
    ]
