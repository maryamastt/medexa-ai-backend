# Generated manually to resolve parallel leaves after
# 1c8872a (0003_rls_rule_layer_result) and 83eeb19 (0003_initial → 0004_infra_rls).

from django.db import migrations


class Migration(migrations.Migration):

    dependencies = [
        ("common", "0003_rls_rule_layer_result"),
        ("common", "0004_infra_rls"),
    ]

    operations = []
