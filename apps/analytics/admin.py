from django.contrib import admin

from apps.analytics.models import ImpactMetric


@admin.register(ImpactMetric)
class ImpactMetricAdmin(admin.ModelAdmin):
    list_display = (
        "id",
        "organization",
        "period_start",
        "period_end",
        "first_pass_rate",
        "claims_in_flight",
    )
    raw_id_fields = ("organization",)
