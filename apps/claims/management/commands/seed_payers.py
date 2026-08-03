from django.core.management.base import BaseCommand

from apps.claims.models import Payer

DEMO_PAYERS = [
    {"code": "DAMAN", "name": "Daman", "default_sla_minutes": 240},
    {"code": "ENAYA", "name": "ENAYA", "default_sla_minutes": 180},
    {"code": "SUKOON", "name": "Sukoon", "default_sla_minutes": 240},
    {"code": "NEXTCARE", "name": "NEXTCARE", "default_sla_minutes": 300},
    {"code": "NEURON", "name": "Neuron", "default_sla_minutes": 240},
]


class Command(BaseCommand):
    help = "Seed ijaza demo payers (ALP-68)"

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
        self.stdout.write(self.style.SUCCESS(f"Done. New={created_n}"))
