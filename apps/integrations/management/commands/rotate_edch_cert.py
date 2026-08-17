from django.core.management.base import BaseCommand, CommandError

from apps.accounts.models import Tenant
from apps.integrations.edch.signing.certificate_registry import (
    identities_nearing_expiry,
    upsert_signing_identity,
)


class Command(BaseCommand):
    help = (
        "WP-50: record a rotated per-facility KMS signing identity "
        "(public cert + key ARN only)."
    )

    def add_arguments(self, parser):
        parser.add_argument("--tenant-slug", default="")
        parser.add_argument("--kms-key-arn", default="")
        parser.add_argument("--certificate-cn", default="")
        parser.add_argument("--expires-at", default="", help="YYYY-MM-DD")
        parser.add_argument("--list-expiring", action="store_true")

    def handle(self, *args, **options):
        if options["list_expiring"]:
            for ident in identities_nearing_expiry():
                self.stdout.write(
                    f"{ident.sender_id} expires {ident.expires_at} key={ident.key_id}"
                )
            return
        if not options["tenant_slug"] or not options["kms_key_arn"] or not options["certificate_cn"]:
            raise CommandError(
                "--tenant-slug, --kms-key-arn, and --certificate-cn are required "
                "unless --list-expiring."
            )
        try:
            tenant = Tenant.objects.get(slug=options["tenant_slug"])
        except Tenant.DoesNotExist as exc:
            raise CommandError("Unknown tenant slug.") from exc
        expires = options["expires_at"] or None
        from datetime import date

        expires_d = date.fromisoformat(expires) if expires else None
        ident = upsert_signing_identity(
            tenant,
            kms_key_arn=options["kms_key_arn"],
            certificate_cn=options["certificate_cn"],
            expires_at=expires_d,
            status="active",
        )
        self.stdout.write(
            self.style.SUCCESS(
                f"Rotated signing identity sender={ident.sender_id} cn={ident.certificate_cn}"
            )
        )
