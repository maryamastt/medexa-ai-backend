"""
Wipe Medexa domain data (keeps Django framework tables + migrations).
Usage: python manage.py flush_medexa_data --yes
"""

from django.core.management.base import BaseCommand
from django.db import connection, transaction


# Order: children first (FK-safe). Framework tables excluded.
DOMAIN_TABLES = [
    "agent_decision_chunks",
    "agent_decision_rules",
    "appeals",
    "complaints",
    "denials",
    "inbox_items",
    "claim_comments",
    "claim_missing_info_items",
    "claim_status_history",
    "claim_lines",
    "claim_submissions",
    "remittances",
    "remittance_lines",
    "ledger_entries",
    "reconciliation_reviews",
    "denial_handoffs",
    "eligibility_checks",
    "preauth_requests",
    "divergences",
    "human_reviews",
    "agent_decisions",
    "agent_runs",
    "trust_graduations",
    "attested_codes",
    "proposed_codes",
    "clinical_facts",
    "encounter_sessions",
    "documents",
    "claims",
    "encounters",
    "stays",
    "coverages",
    "patients",
    "payer_playbook_items",
    "sla_policies",
    "rule_citations",
    "embedding_chunks",
    "knowledge_documents",
    "audit_events",
    "impact_metrics",
    "integration_connections",
    "oauth_identities",
    "organization_settings",
    "users_groups",
    "users_user_permissions",
    "users",
    "facilities",
    "organizations",
    "payers",
    "agents",
    "rules",
]


class Command(BaseCommand):
    help = "Delete all Medexa business rows (not django_migrations / auth_permission)."

    def add_arguments(self, parser):
        parser.add_argument(
            "--yes",
            action="store_true",
            help="Required confirm flag to actually wipe data.",
        )

    @transaction.atomic
    def handle(self, *args, **options):
        if not options["yes"]:
            self.stderr.write("Refusing to wipe without --yes")
            return

        with connection.cursor() as cur:
            # Disable FK checks briefly via TRUNCATE CASCADE on listed tables that exist
            existing = set()
            cur.execute(
                "SELECT tablename FROM pg_tables WHERE schemaname='public'"
            )
            existing = {r[0] for r in cur.fetchall()}

            to_wipe = [t for t in DOMAIN_TABLES if t in existing]
            if not to_wipe:
                self.stdout.write("No domain tables found.")
                return

            # TRUNCATE ... CASCADE handles FK order
            joined = ", ".join(f'"{t}"' for t in to_wipe)
            cur.execute(f"TRUNCATE TABLE {joined} RESTART IDENTITY CASCADE;")
            self.stdout.write(
                self.style.SUCCESS(f"Wiped {len(to_wipe)} tables (identity reset).")
            )
            for t in to_wipe:
                self.stdout.write(f"  - {t}")
