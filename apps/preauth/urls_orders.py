"""Order-scoped Pre-Auth routes — API Spec §5.6 / WP-173."""

from django.urls import path

from apps.preauth.api_orders import (
    AuthorizationAssessView,
    AuthorizationDetailView,
    AuthorizationRequirementView,
    AuthorizationReviewView,
    AuthorizationSubmitView,
)
from apps.preauth.handoff import PreauthHandoffView
from apps.preauth.demo_scenarios import PreauthDemoScenariosView
from apps.preauth.queue import PreauthQueueView

urlpatterns = [
    path(
        "preauth/queue/",
        PreauthQueueView.as_view(),
        name="preauth-queue",
    ),
    path(
        "preauth/handoff/",
        PreauthHandoffView.as_view(),
        name="preauth-handoff",
    ),
    path(
        "preauth/demo-scenarios/",
        PreauthDemoScenariosView.as_view(),
        name="preauth-demo-scenarios",
    ),
    path(
        "orders/<uuid:order_id>/authorization/requirement/",
        AuthorizationRequirementView.as_view(),
        name="preauth-order-requirement",
    ),
    path(
        "orders/<uuid:order_id>/authorization/assess/",
        AuthorizationAssessView.as_view(),
        name="preauth-order-assess",
    ),
    path(
        "orders/<uuid:order_id>/authorization/review/",
        AuthorizationReviewView.as_view(),
        name="preauth-order-review",
    ),
    path(
        "orders/<uuid:order_id>/authorization/submit/",
        AuthorizationSubmitView.as_view(),
        name="preauth-order-submit",
    ),
    path(
        "orders/<uuid:order_id>/authorization/",
        AuthorizationDetailView.as_view(),
        name="preauth-order-detail",
    ),
]
