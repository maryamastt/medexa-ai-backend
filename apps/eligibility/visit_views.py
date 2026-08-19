from django.utils import timezone
from rest_framework import status
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.permissions import (
    AuthenticationContextError,
    CanAuthorizeEmergencyBypass,
    CanOperateEligibility,
    IsReviewerOrAdmin,
    authenticated_context,
)
from apps.encounters.visit_services import VisitDomainError
from .models import EligibilityReview
from .visit_serializers import (
    EligibilityBenefitSerializer, EligibilityBypassRequestSerializer, EligibilityBypassSerializer,
    EligibilityOperationSerializer, EligibilityResolveSerializer, EligibilityResultSerializer,
    EligibilityReviewResolveSerializer, EligibilityReviewSerializer,
)
from .visit_services import EligibilityOperation, VisitEligibilityError, VisitEligibilityService


def error_response(exc):
    return Response({"error": {"code": exc.code, "message": exc.message, "details": getattr(exc, "details", [])}}, status=exc.http_status)


class EligibilityBaseView(APIView):
    permission_classes = [CanOperateEligibility]
    def context(self, request):
        try:
            user = authenticated_context(request)
            return user, user.tenant_id
        except (AuthenticationContextError, VisitDomainError) as exc:
            raise VisitEligibilityError(exc.code, exc.message, exc.http_status) from exc


class VisitEligibilityView(EligibilityBaseView):
    def get(self, request, visit_id):
        try:
            _user, tenant_id = self.context(request)
            return Response(EligibilityResultSerializer(VisitEligibilityService().current(tenant_id, visit_id)).data)
        except VisitEligibilityError as exc:
            return error_response(exc)
    def post(self, request, visit_id):
        try:
            user, tenant_id = self.context(request)
            operation = VisitEligibilityService().execute(tenant_id, visit_id, user, scenario=request.headers.get("X-Eligibility-Scenario"), idempotency_key=request.headers.get("Idempotency-Key"))
            return Response(EligibilityOperationSerializer(operation).data, status=status.HTTP_200_OK if operation.idempotent_replay else status.HTTP_201_CREATED)
        except VisitEligibilityError as exc:
            return error_response(exc)


class VisitEligibilityHistoryView(EligibilityBaseView):
    def get(self, request, visit_id):
        try:
            _user, tenant_id = self.context(request)
            return Response(EligibilityResultSerializer(VisitEligibilityService().history(tenant_id, visit_id), many=True).data)
        except VisitEligibilityError as exc:
            return error_response(exc)


class VisitEligibilityBenefitsView(EligibilityBaseView):
    def get(self, request, visit_id):
        try:
            _user, tenant_id = self.context(request)
            check = VisitEligibilityService().current(tenant_id, visit_id)
            return Response(EligibilityBenefitSerializer(check.benefits.all(), many=True).data)
        except VisitEligibilityError as exc:
            return error_response(exc)


class VisitEligibilityResolveView(EligibilityBaseView):
    def post(self, request, visit_id):
        serializer = EligibilityResolveSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            user, tenant_id = self.context(request)
            check = VisitEligibilityService().resolve(tenant_id, visit_id, serializer.validated_data["candidateId"], user, serializer.validated_data["note"])
            return Response(EligibilityResultSerializer(check).data)
        except VisitEligibilityError as exc:
            return error_response(exc)


class VisitEligibilityBypassView(EligibilityBaseView):
    permission_classes = [CanAuthorizeEmergencyBypass]
    def post(self, request, visit_id):
        serializer = EligibilityBypassRequestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            user, tenant_id = self.context(request)
            bypass = VisitEligibilityService().bypass(tenant_id, visit_id, serializer.validated_data["justification"], user)
            return Response(EligibilityBypassSerializer(bypass).data, status=201)
        except VisitEligibilityError as exc:
            return error_response(exc)


class VisitEligibilityReconcileView(EligibilityBaseView):
    def post(self, request, visit_id):
        try:
            user, tenant_id = self.context(request)
            operation = VisitEligibilityService().reconcile(tenant_id, visit_id, user, scenario=request.headers.get("X-Eligibility-Scenario"))
            return Response(EligibilityOperationSerializer(operation).data)
        except VisitEligibilityError as exc:
            return error_response(exc)


class EligibilityReviewerInboxView(APIView):
    permission_classes = [IsReviewerOrAdmin]
    def get(self, request):
        try:
            user = authenticated_context(request)
            reviews = EligibilityReview.objects.filter(tenant_id=user.tenant_id, status="OPEN").order_by("-priority", "created_at")
            return Response(EligibilityReviewSerializer(reviews, many=True).data)
        except (AuthenticationContextError, VisitDomainError) as exc:
            return Response({"error": {"code": exc.code, "message": exc.message}}, status=exc.http_status)


class EligibilityReviewResolveView(APIView):
    permission_classes = [IsReviewerOrAdmin]
    def post(self, request, review_id):
        serializer = EligibilityReviewResolveSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            user = authenticated_context(request)
            review = EligibilityReview.objects.filter(id=review_id, tenant_id=user.tenant_id).first()
            if review is None:
                return Response({"error": {"code": "REVIEW_NOT_FOUND", "message": "Review not found."}}, status=404)
            review.status, review.decision, review.explanation = "RESOLVED", serializer.validated_data["decision"], serializer.validated_data["explanation"]
            review.reviewer, review.resolved_at = user, timezone.now()
            review.save(update_fields=["status", "decision", "explanation", "reviewer", "resolved_at", "updated_at"])
            return Response(EligibilityReviewSerializer(review).data)
        except (AuthenticationContextError, VisitDomainError) as exc:
            return Response({"error": {"code": exc.code, "message": exc.message}}, status=exc.http_status)
