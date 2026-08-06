from django.db import migrations, models


class Migration(migrations.Migration):
    """Align migration state: TranscriptSegment PK is BigAutoField (int8)."""

    dependencies = [
        ("ambient_transcripts", "0001_initial"),
        ("ambient_audio", "0002_uuid_pk_to_bigint"),
    ]

    operations = [
        migrations.SeparateDatabaseAndState(
            state_operations=[
                migrations.AlterField(
                    model_name="transcriptsegment",
                    name="id",
                    field=models.BigAutoField(
                        auto_created=True, primary_key=True, serialize=False, verbose_name="ID"
                    ),
                ),
            ],
            database_operations=[],
        ),
    ]
