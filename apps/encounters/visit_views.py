from rest_framework import status
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.permissions import CanAccessVisits
from apps.eligibility.visit_serializers import EligibilityOperationSerializer
from apps.eligibility.visit_services import VisitEligibilityError, VisitEligibilityService
from .visit_serializers import VisitCreateSerializer, VisitSerializer
from .visit_services import VisitDomainError, VisitService


def authenticated_context(request):
    user = getattr(request, "user", None)
    if not user or not getattr(user, "is_authenticated", False):
        raise VisitDomainError("AUTHENTICATION_REQUIRED", "Authentication is required.", 401)
    if not getattr(user, "tenant_id", None):
        raise VisitDomainError("TENANT_CONTEXT_REQUIRED", "The authenticated user has no tenant context.", 403)
    return user


class VisitCollectionView(APIView):
    permission_classes = [CanAccessVisits]

    def get(self, request):
        try:
            user = authenticated_context(request)
            return Response(VisitSerializer(VisitService().list(user.tenant_id), many=True).data)
        except VisitDomainError as exc:
            return Response({"error": {"code": exc.code, "message": exc.message}}, status=exc.http_status)

    def post(self, request):
        serializer = VisitCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        values = serializer.validated_data
        try:
            user = authenticated_context(request)
            result = VisitService().create_or_reuse(
                tenant_id=user.tenant_id, user=user, emirates_id=values["emiratesId"],
                coverage_id=values.get("coverageId"), coverage_supplied="coverageId" in request.data,
                facility_id=values["facilityId"], department=values["department"],
                visit_type=values["visitType"], service_type=values["serviceType"],
                service_context_source=values["serviceContextSource"],
            )
            data = dict(VisitSerializer(result.visit).data)
            data["reused"] = result.reused
            if result.visit.coverage_id:
                current = VisitEligibilityService()._current_for_visit(result.visit)
                operation = (type("Replay", (), {"check": current, "idempotent_replay": True})() if result.reused and current else VisitEligibilityService().execute(user.tenant_id, result.visit.id, user, scenario=request.headers.get("X-Eligibility-Scenario")))
                data["eligibilityOperation"] = EligibilityOperationSerializer(operation).data
                data["eligibilityState"] = data["eligibilityOperation"]["outcome"]
            else:
                data["eligibilityOperation"] = None
            return Response(data, status=status.HTTP_200_OK if result.reused else status.HTTP_201_CREATED)
        except (VisitDomainError, VisitEligibilityError) as exc:
            return Response({"error": {"code": exc.code, "message": exc.message}}, status=exc.http_status)


class VisitDetailView(APIView):
    permission_classes = [CanAccessVisits]
    def get(self, request, visit_id):
        try:
            user = authenticated_context(request)
            visit = VisitService().get(user.tenant_id, visit_id)
            if visit is None:
                raise VisitDomainError("VISIT_NOT_FOUND", "The Visit was not found.", 404)
            return Response(VisitSerializer(visit).data)
        except VisitDomainError as exc:
            return Response({"error": {"code": exc.code, "message": exc.message}}, status=exc.http_status)
