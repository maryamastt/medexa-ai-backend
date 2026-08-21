"""
Management command: run_live_rcm_pipeline

Triggers the full 5-agent Live RCM pipeline synchronously for local testing
without needing Celery running.

Usage:
    python manage.py run_live_rcm_pipeline
    python manage.py run_live_rcm_pipeline --scenario DEMO-PA-DOC-REQ --tenant live-rcm-demo
"""
from __future__ import annotations

import json

from django.core.management.base import BaseCommand

from apps.common.live_runner import LiveRCMPipeline


class Command(BaseCommand):
    help = "Run the Live 5-Agent RCM pipeline end-to-end (synchronous, for testing)."

    def add_arguments(self, parser):
        parser.add_argument(
            "--scenario",
            type=str,
            default="DEMO-PA-DOC-REQ",
            help="Demo scenario key (default: DEMO-PA-DOC-REQ)",
        )
        parser.add_argument(
            "--tenant",
            type=str,
            default="live-rcm-demo",
            help="Tenant slug to use (default: live-rcm-demo; will be created if absent)",
        )

    def handle(self, *args, **options):
        scenario = options["scenario"]
        tenant_slug = options["tenant"]

        self.stdout.write(
            self.style.SUCCESS(
                f"\n=== Live 5-Agent RCM Pipeline | Scenario: {scenario} | Tenant: {tenant_slug} ===\n"
            )
        )

        # Resolve (or create) the tenant
        from apps.accounts.models import Tenant
        tenant, _ = Tenant.objects.get_or_create(slug=tenant_slug, defaults={"name": tenant_slug})

        pipeline = LiveRCMPipeline(tenant_id=str(tenant.id), scenario=scenario)
        result = pipeline.run()

        self.stdout.write(
            self.style.SUCCESS(f"\nOperation Ref : {result.operation_ref}")
        )
        self.stdout.write(
            self.style.SUCCESS(f"Final Status  : {result.final_status.upper()}\n")
        )
        self.stdout.write("--- Agent Steps ---")
        for step in result.steps:
            color = self.style.SUCCESS if step.status == "succeeded" else self.style.ERROR
            self.stdout.write(
                color(f"[{step.agent}] status={step.status} decision={step.decision}")
            )
            self.stdout.write(f"  Narrative: {step.narrative[:200]}...")
            if step.error:
                self.stdout.write(self.style.WARNING(f"  Error    : {step.error}"))
            self.stdout.write("")

        # Pretty-print JSON summary
        self.stdout.write("--- Full Result (JSON) ---")
        self.stdout.write(json.dumps(result.as_dict(), indent=2, default=str))
