from django.db import migrations


def backfill_status(apps, schema_editor):
    Rule = apps.get_model("rules", "Rule")
    Rule.objects.filter(is_active=False).exclude(
        status__in=("replaced", "retired")
    ).update(status="retired")
    Rule.objects.filter(is_active=True, effective_to__isnull=True).update(
        status="active"
    )
    Rule.objects.filter(is_active=True).exclude(effective_to__isnull=True).update(
        status="replaced", is_active=False
    )


def noop(apps, schema_editor):
    pass


class Migration(migrations.Migration):

    dependencies = [
        ("rules", "0003_rule_status_versioning"),
    ]

    operations = [
        migrations.RunPython(backfill_status, noop),
    ]
