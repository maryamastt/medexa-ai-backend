from django.core.management.base import BaseCommand

from apps.integrations.edch.brvr.importer import import_brvr_register_from_path


class Command(BaseCommand):
    help = (
        "Import the eClaimLink BRVR register (WP-52). DHA rows are inserted "
        "verbatim and never updated; local overlays upsert separately."
    )

    def add_arguments(self, parser):
        parser.add_argument(
            "--path",
            default="",
            help="JSON file {version, rules[]}. Defaults to the load-bearing catalog.",
        )

    def handle(self, *args, **options):
        path = options.get("path") or None
        result = import_brvr_register_from_path(path)
        self.stdout.write(
            self.style.SUCCESS(
                "BRVR register {version}: created={created} "
                "skipped_immutable={skipped_immutable} local_upserts={local_upserts}".format(
                    **result
                )
            )
        )
