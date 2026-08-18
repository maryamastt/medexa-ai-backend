# IntegrationConnection now lives on accounts; keep migration graph node only.

from django.db import migrations


class Migration(migrations.Migration):

    initial = True

    dependencies = [
        ("accounts", "0001_initial"),
    ]

    operations = []
