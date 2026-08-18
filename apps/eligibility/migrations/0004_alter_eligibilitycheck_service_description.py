from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
    ("eligibility", "0003_eligibilitybypass_eligibilitycandidate_and_more"),
]

    operations = [
        migrations.AlterField(
            model_name="eligibilitycheck",
            name="service_description",
            field=models.CharField(blank=True, default="", max_length=600),
        ),
    ]
