from django.core.management.base import BaseCommand

from apps.integrations.edch.retry.sweep import sweep_stuck_correlations


class Command(BaseCommand):
    help = "WP-51 — log EDCH correlations stuck awaiting payer response."

    def add_arguments(self, parser):
        parser.add_argument(
            "--hours",
            type=float,
            default=None,
            help="Staleness window (default: EDCH_SWEEP_STUCK_HOURS).",
        )

    def handle(self, *args, **options):
        rows = sweep_stuck_correlations(hours=options["hours"])
        self.stdout.write(self.style.WARNING(f"stuck correlations: {len(rows)}"))
        for row in rows:
            self.stdout.write(
                f"  {row['correlation_id']} purpose={row['purpose']} "
                f"status={row['status']} updated={row['updated_at']}"
            )
