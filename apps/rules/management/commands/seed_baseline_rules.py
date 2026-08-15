"""
Push the verified public baseline into the connected database (Supabase).

LLD §3.3.10 / SOW WP-99–104: registers are populated data, not agent code.
JSON in apps/rules/fixtures/baseline_v1/ is the git source; this command
writes the live Postgres catalogue.

Intended ops: one person (you) runs this once against shared Supabase.
Everyone else uses the same DATABASE_URL and reads the rows — no local seed.

Usage:
  python manage.py seed_baseline_rules --dry-run
  python manage.py seed_baseline_rules
"""
from __future__ import annotations

from django.core.management.base import BaseCommand, CommandError

from apps.rules.baseline import apply_baseline, catalog_meta


class Command(BaseCommand):
    help = (
        "Upsert Medexa verified public pre-auth baseline into rule / "
        "admission_rule / regulatory_rule / brvr_rule (idempotent)."
    )

    def add_arguments(self, parser):
        parser.add_argument(
            "--dry-run",
            action="store_true",
            help="Validate JSON and condition strings; do not write to the database.",
        )

    def handle(self, *args, **options):
        meta = catalog_meta()
        dry_run = bool(options["dry_run"])
        self.stdout.write(
            f"Catalog {meta.get('catalog')} v{meta.get('version')} "
            f"({meta.get('verified_on')}) dry_run={dry_run}"
        )
        try:
            report = apply_baseline(dry_run=dry_run)
        except Exception as exc:
            raise CommandError(str(exc)) from exc

        for table, count in sorted(report.created.items()):
            self.stdout.write(self.style.SUCCESS(f"  {table}: {count} created (or would create)"))
        for table, count in sorted(report.updated.items()):
            self.stdout.write(f"  {table}: {count} updated")
        if dry_run:
            self.stdout.write(self.style.WARNING("Dry run — no database writes."))
            return
        self.stdout.write(
            self.style.SUCCESS(
                "Seeded shared catalogue. Teammates with this DATABASE_URL see the rows; they do not re-run this."
            )
        )
