# Rebuild ambient tables with bigint PKs (uuid → int8). Demo data is dropped.

from django.db import migrations, models


def rebuild_ambient_tables(apps, schema_editor):
    """
    Drop UUID ambient tables and recreate from current model definitions
    (BigAutoField / int8 PKs). Historical migration state still has UUID until
    sibling 0002 state migrations run, so we import live models here.
    """
    from apps.ambient_listening.audio.models import AudioSegment, AudioSession
    from apps.ambient_listening.clinical_facts.models import ClinicalFact
    from apps.ambient_listening.coding.models import AttestedCode, ProposedCode
    from apps.ambient_listening.soap_notes.models import SoapNote
    from apps.ambient_listening.transcripts.models import TranscriptSegment

    connection = schema_editor.connection
    tables = [
        "ambient_soap_notes_soapnote_source_clinical_facts",
        "ambient_soap_notes_soapnote",
        "ambient_coding_attestedcode",
        "ambient_coding_proposedcode",
        "ambient_clinical_facts_clinicalfact_transcript_segments",
        "ambient_clinical_facts_clinicalfact",
        "ambient_transcripts_transcriptsegment",
        "ambient_audio_audiosegment",
        "ambient_audio_audiosession",
    ]
    with connection.cursor() as cursor:
        for table in tables:
            cursor.execute(f'DROP TABLE IF EXISTS "{table}" CASCADE')

    # create_model also builds M2M through tables — do not recreate those.
    for model in (
        AudioSession,
        AudioSegment,
        TranscriptSegment,
        ClinicalFact,
        ProposedCode,
        AttestedCode,
        SoapNote,
    ):
        schema_editor.create_model(model)


class Migration(migrations.Migration):
    """
    Convert ambient UUID primary keys to BigAutoField (int8).

    Existing ambient rows are wiped (safe for current mock/demo data).
    """

    dependencies = [
        ("ambient_audio", "0001_initial"),
        ("ambient_transcripts", "0001_initial"),
        ("ambient_clinical_facts", "0001_initial"),
        ("ambient_coding", "0001_initial"),
        ("ambient_soap_notes", "0001_initial"),
        ("encounters", "0002_unify_ambient_onto_medexa"),
    ]

    operations = [
        migrations.SeparateDatabaseAndState(
            state_operations=[
                migrations.AlterField(
                    model_name="audiosession",
                    name="id",
                    field=models.BigAutoField(
                        auto_created=True, primary_key=True, serialize=False, verbose_name="ID"
                    ),
                ),
                migrations.AlterField(
                    model_name="audiosegment",
                    name="id",
                    field=models.BigAutoField(
                        auto_created=True, primary_key=True, serialize=False, verbose_name="ID"
                    ),
                ),
            ],
            database_operations=[
                migrations.RunPython(rebuild_ambient_tables, migrations.RunPython.noop),
            ],
        ),
    ]
