from django.urls import path
from apps.eligibility.visit_views import (
    EligibilityReviewerInboxView, EligibilityReviewResolveView,
    VisitEligibilityBenefitsView, VisitEligibilityBypassView,
    VisitEligibilityHistoryView, VisitEligibilityReconcileView,
    VisitEligibilityResolveView, VisitEligibilityView,
)
from .visit_views import VisitCollectionView, VisitDetailView

urlpatterns = [
    path("visits", VisitCollectionView.as_view(), name="visit-collection"),
    path("visits/<uuid:visit_id>", VisitDetailView.as_view(), name="visit-detail"),
    path("visits/<uuid:visit_id>/eligibility", VisitEligibilityView.as_view(), name="visit-eligibility"),
    path("visits/<uuid:visit_id>/eligibility/history", VisitEligibilityHistoryView.as_view(), name="visit-eligibility-history"),
    path("visits/<uuid:visit_id>/eligibility/benefits", VisitEligibilityBenefitsView.as_view(), name="visit-eligibility-benefits"),
    path("visits/<uuid:visit_id>/eligibility/resolve", VisitEligibilityResolveView.as_view(), name="visit-eligibility-resolve"),
    path("visits/<uuid:visit_id>/eligibility/bypass", VisitEligibilityBypassView.as_view(), name="visit-eligibility-bypass"),
    path("visits/<uuid:visit_id>/eligibility/reconcile", VisitEligibilityReconcileView.as_view(), name="visit-eligibility-reconcile"),
    path("reviewer-inbox/eligibility", EligibilityReviewerInboxView.as_view(), name="eligibility-reviewer-inbox"),
    path("reviewer-inbox/eligibility/<uuid:review_id>/resolve", EligibilityReviewResolveView.as_view(), name="eligibility-review-resolve"),
]
