from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ("encounters", "0003_encounter_visit_visit_benefit_category_and_more"),
    ]

    operations = [
        migrations.AlterField(
            model_name="visit",
            name="service_description",
            field=models.CharField(blank=True, default="", max_length=600),
        ),
    ]
