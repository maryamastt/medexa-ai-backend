from django.core.management.base import BaseCommand

from apps.accounts.models import Tenant
from apps.integrations.edch.transport.poller import (
    poll_all_facilities,
    poll_new_transactions,
    search_remittances_all_facilities,
    search_remittances_lookback,
)


class Command(BaseCommand):
    help = "WP-49: poll GetNewTransactions or SearchTransactions (RA lookback)."

    def add_arguments(self, parser):
        parser.add_argument("--tenant-slug", default="")
        parser.add_argument(
            "--search-remittances",
            action="store_true",
            help="SearchTransactions for Remittance.Advice over EDCH_RA_POLL_LOOKBACK_DAYS.",
        )

    def handle(self, *args, **options):
        slug = options["tenant_slug"]
        search_ra = options["search_remittances"]
        if slug:
            tenant = Tenant.objects.get(slug=slug)
            if search_ra:
                receipts = search_remittances_lookback(tenant.id)
                self.stdout.write(f"searched {len(receipts)} remittance file(s) for {slug}")
                return
            receipts = poll_new_transactions(tenant.id)
            self.stdout.write(f"polled {len(receipts)} file(s) for {slug}")
            return
        if search_ra:
            count = search_remittances_all_facilities()
            self.stdout.write(f"searched {count} remittance file(s) across facilities")
            return
        count = poll_all_facilities()
        self.stdout.write(f"polled {count} file(s) across facilities")
