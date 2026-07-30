from django.db import models

from apps.accounts.models import Organization, TimeStampedModel


class ImpactMetric(TimeStampedModel):
    organization = models.ForeignKey(
        Organization, on_delete=models.CASCADE, related_name="impact_metrics"
    )
    period_start = models.DateField()
    period_end = models.DateField()
    first_pass_rate = models.FloatField(null=True, blank=True)
    avg_approval_hours = models.FloatField(null=True, blank=True)
    denials_prevented = models.PositiveIntegerField(default=0)
    aed_recovered = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    hours_saved = models.FloatField(default=0)
    claims_in_flight = models.PositiveIntegerField(default=0)
    near_sla_count = models.PositiveIntegerField(default=0)
    divergences_pending = models.PositiveIntegerField(default=0)
    agents_healthy = models.PositiveIntegerField(default=0)

    class Meta:
        db_table = "impact_metrics"
        verbose_name_plural = "impact metrics"
