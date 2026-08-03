# Aarib: extend Claim.Status + InboxItem choices after master's alp66 0003.

from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("claims", "0003_claims_module_alp66"),
    ]

    operations = [
        migrations.AlterField(
            model_name="claim",
            name="status",
            field=models.CharField(
                choices=[
                    ("ready_for_eligibility", "Ready for Eligibility"),
                    ("eligibility_failed", "Eligibility Failed"),
                    ("eligibility_pending", "Eligibility Pending"),
                    ("eligibility_done", "Eligibility Done"),
                    ("ready_for_preauth", "Ready for Pre-Auth"),
                    ("preauth_pending", "Pre-Auth Pending"),
                    ("preauth_done", "Pre-Auth Done"),
                    ("pending_human_review", "Pending Human Review"),
                    ("under_review", "Under Review"),
                    ("approved", "Approved"),
                    ("overridden", "Overridden"),
                    ("escalated", "Escalated"),
                    ("submitted", "Submitted"),
                    ("submission_failed", "Submission Failed"),
                    ("adjudicated", "Adjudicated"),
                    ("reconciled", "Reconciled"),
                    ("underpaid", "Underpaid"),
                    ("appeal_submitted", "Appeal Submitted"),
                    ("appeal_won", "Appeal Won"),
                    ("appeal_lost", "Appeal Lost"),
                ],
                db_index=True,
                default="ready_for_eligibility",
                max_length=32,
            ),
        ),
        migrations.AlterField(
            model_name="inboxitem",
            name="item_type",
            field=models.CharField(
                choices=[
                    ("claim", "Claim"),
                    ("stay", "Stay"),
                    ("denial", "Denial"),
                    ("divergence", "Divergence"),
                    ("preauth_review", "Pre-Auth Review"),
                    ("eligibility_review", "Eligibility Review"),
                ],
                max_length=32,
            ),
        ),
        migrations.AlterField(
            model_name="inboxitem",
            name="priority",
            field=models.CharField(
                choices=[
                    ("low", "Low"),
                    ("normal", "Normal"),
                    ("high", "High"),
                    ("urgent", "Urgent"),
                    ("critical", "Critical"),
                ],
                default="normal",
                max_length=16,
            ),
        ),
        migrations.AlterField(
            model_name="inboxitem",
            name="status",
            field=models.CharField(
                choices=[
                    ("open", "Open"),
                    ("in_progress", "In Progress"),
                    ("done", "Done"),
                    ("closed", "Closed"),
                    ("dismissed", "Dismissed"),
                ],
                default="open",
                max_length=32,
            ),
        ),
    ]
