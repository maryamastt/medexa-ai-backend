# Generated manually — RuleCitation default ordering for Claim Room lists

from django.db import migrations


class Migration(migrations.Migration):

    dependencies = [
        ("rules", "0006_rule_citation_agent_run_results"),
    ]

    operations = [
        migrations.AlterModelOptions(
            name="rulecitation",
            options={
                "ordering": ["-created_at", "citation_id"],
            },
        ),
    ]
