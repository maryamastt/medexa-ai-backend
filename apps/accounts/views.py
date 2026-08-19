from drf_spectacular.utils import extend_schema, extend_schema_view
from rest_framework import status, viewsets
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.models import Facility, Tenant
from apps.accounts.permissions import CanAccessVisits, current_request_user
from apps.accounts.serializers import (
    AppUserSerializer,
    FacilitySerializer,
    TenantSerializer,
    WorkspaceSignupSerializer,
)


@extend_schema_view(
    create=extend_schema(summary="Create tenant"),
    list=extend_schema(summary="List tenants"),
    retrieve=extend_schema(summary="Get tenant"),
)
class TenantViewSet(viewsets.ModelViewSet):
    queryset = Tenant.objects.all()
    serializer_class = TenantSerializer
    http_method_names = ["get", "post", "put", "patch", "head", "options"]
    search_fields = ("name", "slug")


# Back-compat alias.
OrganizationViewSet = TenantViewSet


class WorkspaceSignupView(APIView):
    permission_classes = [AllowAny]
    authentication_classes = []

    @extend_schema(
        summary="Create workspace (signup)",
        request=WorkspaceSignupSerializer,
        responses={201: AppUserSerializer},
    )
    def post(self, request):
        serializer = WorkspaceSignupSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        result = serializer.save()
        return Response(
            {
                "user": AppUserSerializer(result["user"]).data,
                "organization": TenantSerializer(result["tenant"]).data,
                "tenant": TenantSerializer(result["tenant"]).data,
            },
            status=status.HTTP_201_CREATED,
        )


class MeView(APIView):
    @extend_schema(summary="Current user profile", responses={200: AppUserSerializer})
    def get(self, request):
        if not request.user or not request.user.is_authenticated:
            return Response({"detail": "Not authenticated."}, status=401)
        return Response(AppUserSerializer(request.user).data)


class FacilityListView(APIView):
    permission_classes = [CanAccessVisits]

    @extend_schema(
        summary="List facilities for the authenticated tenant",
        responses={200: FacilitySerializer(many=True)},
    )
    def get(self, request):
        user = current_request_user(request)
        if user is None:
            return Response(
                {
                    "error": {
                        "code": "AUTHENTICATION_REQUIRED",
                        "message": "Authentication is required.",
                    }
                },
                status=status.HTTP_401_UNAUTHORIZED,
            )
        if not getattr(user, "tenant_id", None):
            return Response(
                {
                    "error": {
                        "code": "TENANT_CONTEXT_REQUIRED",
                        "message": "The authenticated user has no tenant context.",
                    }
                },
                status=status.HTTP_403_FORBIDDEN,
            )
        facilities = Facility.objects.filter(tenant_id=user.tenant_id)
        if request.query_params.get("active", "").lower() == "true":
            facilities = facilities.filter(active=True)
        return Response(FacilitySerializer(facilities, many=True).data)
