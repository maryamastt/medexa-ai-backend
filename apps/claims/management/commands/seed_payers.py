from django.core.management.base import BaseCommand

from apps.claims.models import Payer
from apps.preauth.models import PriorAuthPolicy

DEMO_PAYERS = [
    {"code": "DAMAN", "name": "Daman", "default_sla_minutes": 240},
    {"code": "ENAYA", "name": "ENAYA", "default_sla_minutes": 180},
    {"code": "SUKOON", "name": "Sukoon", "default_sla_minutes": 240},
    {"code": "NEXTCARE", "name": "NEXTCARE", "default_sla_minutes": 300},
    {"code": "NEURON", "name": "Neuron", "default_sla_minutes": 240},
]

# Demo CPT gates so preauth "not_required" handoff can be exercised.
DEMO_PRIOR_AUTH = [
    {"cpt_code": "97110", "pre_auth_required": PriorAuthPolicy.PreAuthRequired.NOT_REQUIRED},
    {"cpt_code": "99213", "pre_auth_required": PriorAuthPolicy.PreAuthRequired.NOT_REQUIRED},
    {"cpt_code": "27447", "pre_auth_required": PriorAuthPolicy.PreAuthRequired.REQUIRED},
]


class Command(BaseCommand):
    help = "Seed ijaza demo payers (ALP-68) + sample PriorAuthPolicy rows"

    def handle(self, *args, **options):
        created_n = 0
        for row in DEMO_PAYERS:
            _, created = Payer.objects.get_or_create(
                code=row["code"],
                defaults={
                    "name": row["name"],
                    "country": "AE",
                    "default_sla_minutes": row["default_sla_minutes"],
                    "is_active": True,
                },
            )
            if created:
                created_n += 1
                self.stdout.write(self.style.SUCCESS(f"Created payer {row['code']}"))
            else:
                self.stdout.write(f"Exists: {row['code']}")

        policy_n = 0
        for row in DEMO_PRIOR_AUTH:
            _, created = PriorAuthPolicy.objects.get_or_create(
                payer=None,
                cpt_code=row["cpt_code"],
                defaults={
                    "pre_auth_required": row["pre_auth_required"],
                    "is_active": True,
                },
            )
            if created:
                policy_n += 1
                self.stdout.write(
                    self.style.SUCCESS(
                        f"Created PriorAuthPolicy {row['cpt_code']}={row['pre_auth_required']}"
                    )
                )
            else:
                self.stdout.write(f"Exists policy: {row['cpt_code']}")

        self.stdout.write(
            self.style.SUCCESS(f"Done. New payers={created_n}, new policies={policy_n}")
        )
