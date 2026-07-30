from drf_spectacular.utils import extend_schema, extend_schema_view
from rest_framework import status, viewsets
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.models import Facility, Organization
from apps.accounts.serializers import (
    FacilitySerializer,
    OrganizationSerializer,
    UserSerializer,
    WorkspaceSignupSerializer,
)


@extend_schema_view(
    create=extend_schema(
        summary="Create organization",
        description="Clinic/tenant used by ijaza-fe workspace.",
    ),
    list=extend_schema(summary="List organizations"),
    retrieve=extend_schema(summary="Get organization"),
)
class OrganizationViewSet(viewsets.ModelViewSet):
    queryset = Organization.objects.all()
    serializer_class = OrganizationSerializer
    http_method_names = ["get", "post", "put", "patch", "head", "options"]
    search_fields = ("name",)


@extend_schema_view(
    create=extend_schema(
        summary="Create facility",
        description="Facility/site under an organization (patient home facility).",
    ),
    list=extend_schema(summary="List facilities"),
    retrieve=extend_schema(summary="Get facility"),
)
class FacilityViewSet(viewsets.ModelViewSet):
    queryset = Facility.objects.select_related("organization")
    serializer_class = FacilitySerializer
    http_method_names = ["get", "post", "put", "patch", "head", "options"]
    filterset_fields = ("organization", "is_active", "emirate")


class WorkspaceSignupView(APIView):
    """
    POST /api/auth/signup/
    Persists ijaza Create workspace form → organization + admin user.
    """

    permission_classes = [AllowAny]
    authentication_classes = []

    @extend_schema(
        summary="Create workspace (signup)",
        request=WorkspaceSignupSerializer,
        responses={201: UserSerializer},
    )
    def post(self, request):
        serializer = WorkspaceSignupSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        result = serializer.save()
        return Response(
            {
                "user": UserSerializer(result["user"]).data,
                "organization": OrganizationSerializer(result["organization"]).data,
                "facility": FacilitySerializer(result["facility"]).data,
            },
            status=status.HTTP_201_CREATED,
        )


class MeView(APIView):
    """GET /api/auth/me/ — current logged-in user (profile page)."""

    @extend_schema(summary="Current user profile", responses={200: UserSerializer})
    def get(self, request):
        if not request.user or not request.user.is_authenticated:
            return Response({"detail": "Not authenticated."}, status=401)
        return Response(UserSerializer(request.user).data)
