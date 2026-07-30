from django.db import migrations, models


def collapse_learned(apps, schema_editor):
    Rule = apps.get_model("rules", "Rule")
    Rule.objects.filter(rule_type="LEARNED").update(rule_type="MEDEXA", source="divergence")


def noop_reverse(apps, schema_editor):
    pass


class Migration(migrations.Migration):

    dependencies = [
        ("rules", "0001_initial"),
    ]

    operations = [
        migrations.RunPython(collapse_learned, noop_reverse),
        migrations.AlterField(
            model_name="rule",
            name="rule_type",
            field=models.CharField(
                choices=[
                    ("MEDEXA", "Medexa"),
                    ("REGULATORY", "Regulatory"),
                ],
                max_length=32,
            ),
        ),
    ]
