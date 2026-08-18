"""
Seed a local/dev PKI identity when AWS KMS is not available.

Writes `{slug}.key.pem` (private, gitignored) + `{slug}.cert.pem` (public) and
stores only the public cert + `local:{slug}` key id on the tenant.
"""

from datetime import timedelta

from django.conf import settings
from django.core.management.base import BaseCommand, CommandError
from django.utils import timezone

from apps.accounts.models import Tenant
from apps.integrations.edch.conf import get_edch_settings
from apps.integrations.edch.signing.certificate_registry import upsert_signing_identity
from apps.integrations.edch.signing.local_keys import (
    DEMO_FACILITY_LICENSE,
    DEMO_TENANT_NAME,
    DEMO_TENANT_SLUG,
    key_id_for_slug,
    save_mock_keypair,
)


class Command(BaseCommand):
    help = (
        "WP-50 mock: generate a local RSA key + self-signed cert for a facility "
        "(no AWS KMS). Forbidden when EDCH_ENVIRONMENT=PRODUCTION."
    )

    def add_arguments(self, parser):
        parser.add_argument("--tenant-slug", default="")
        parser.add_argument(
            "--create-demo",
            action="store_true",
            help="Create tenant edch-mock / DHA-LIC-MOCK if missing.",
        )
        parser.add_argument(
            "--force",
            action="store_true",
            help="Regenerate the private key even if the PEM already exists.",
        )
        parser.add_argument("--days", type=int, default=365)

    def handle(self, *args, **options):
        cfg = get_edch_settings()
        if cfg.environment == "PRODUCTION":
            raise CommandError("seed_edch_mock_pki is not allowed in PRODUCTION.")
        if cfg.signing_mode == "kms":
            self.stdout.write(
                self.style.WARNING(
                    "EDCH_SIGNING_MODE=kms — mock keys will not be used until "
                    "you set EDCH_SIGNING_MODE=local."
                )
            )

        directory = cfg.local_signing_keys_dir or str(
            getattr(settings, "EDCH_LOCAL_SIGNING_KEYS_DIR", "")
        )
        if not directory:
            raise CommandError("EDCH_LOCAL_SIGNING_KEYS_DIR is empty.")

        slug = (options["tenant_slug"] or "").strip()
        if slug:
            try:
                tenant = Tenant.objects.get(slug=slug)
            except Tenant.DoesNotExist as exc:
                raise CommandError(f"Unknown tenant slug {slug!r}.") from exc
            if not (tenant.facility_license or "").strip():
                raise CommandError(
                    "Tenant has no facility_license (SenderID). Set it before seeding PKI."
                )
        else:
            tenant = self._demo_tenant(create=True)

        cn = f"PKI:cn={tenant.slug}"
        _key, cert_pem, created = save_mock_keypair(
            directory,
            tenant.slug,
            common_name=cn,
            days=options["days"],
            force=options["force"],
        )
        ident = upsert_signing_identity(
            tenant,
            kms_key_arn=key_id_for_slug(tenant.slug),
            certificate_cn=cn,
            certificate_pem=cert_pem,
            expires_at=timezone.localdate() + timedelta(days=options["days"]),
            status="active",
        )
        action = "generated" if created else "reused"
        self.stdout.write(
            self.style.SUCCESS(
                f"Mock PKI {action}: sender={ident.sender_id} cn={ident.certificate_cn} "
                f"key_id={ident.key_id} dir={directory}"
            )
        )
        self.stdout.write(
            "Private key is on disk only (not stored on the tenant). "
            "Set EDCH_SIGNING_MODE=local to sign with it."
        )

    def _demo_tenant(self, *, create: bool) -> Tenant:
        tenant = Tenant.objects.filter(slug=DEMO_TENANT_SLUG).first()
        if tenant is not None:
            if not (tenant.facility_license or "").strip():
                tenant.facility_license = DEMO_FACILITY_LICENSE
                tenant.save(update_fields=["facility_license", "updated_at"])
            return tenant
        if not create:
            raise CommandError(
                f"Demo tenant {DEMO_TENANT_SLUG!r} does not exist. "
                "Pass --create-demo or --tenant-slug."
            )
        return Tenant.objects.create(
            name=DEMO_TENANT_NAME,
            slug=DEMO_TENANT_SLUG,
            facility_license=DEMO_FACILITY_LICENSE,
        )
