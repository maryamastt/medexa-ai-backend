from django.utils import timezone
from drf_spectacular.utils import OpenApiExample, extend_schema, extend_schema_view
from rest_framework import status, viewsets
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.models import Facility, Organization, User
from apps.accounts.permissions import (
    IsAdmin,
    IsAdminOrReadOnly,
    IsAuthenticatedIfAuthEnabled,
    IsClinicianOrAdmin,
    auth_disabled,
)
from apps.accounts.serializers import (
    FacilitySerializer,
    OrganizationSerializer,
    SigninSerializer,
    SignupSerializer,
    UserSerializer,
    token_response,
)
from apps.common.nesting import NestedViewMixin, get_current_user


@extend_schema(tags=["auth"], summary="Sign up (creates organization + user)")
class SignupView(APIView):
    permission_classes = [AllowAny]
    authentication_classes = []

    def post(self, request):
        ser = SignupSerializer(data=request.data, context={"request": request})
        ser.is_valid(raise_exception=True)
        user = ser.save()
        return Response(token_response(user), status=status.HTTP_201_CREATED)


@extend_schema(tags=["auth"], summary="Sign in with work email + password")
class SigninView(APIView):
    permission_classes = [AllowAny]
    authentication_classes = []

    def post(self, request):
        ser = SigninSerializer(data=request.data, context={"request": request})
        ser.is_valid(raise_exception=True)
        user = ser.validated_data["user"]
        user.last_login_at = timezone.now()
        user.save(update_fields=["last_login_at", "updated_at"])
        return Response(token_response(user))


@extend_schema(
    tags=["auth"],
    summary="Current user profile",
    responses={200: UserSerializer},
)
class MeView(APIView):
    permission_classes = [IsAuthenticatedIfAuthEnabled]

    def get(self, request):
        if auth_disabled() and not request.user.is_authenticated:
            return Response(
                {"detail": "Authentication is disabled; sign in to load profile."},
                status=status.HTTP_401_UNAUTHORIZED,
            )
        return Response(UserSerializer(request.user).data)


@extend_schema_view(
    create=extend_schema(tags=["organization"], summary="Create organization"),
    list=extend_schema(tags=["organization"], summary="List organizations"),
    retrieve=extend_schema(tags=["organization"], summary="Get organization"),
    partial_update=extend_schema(tags=["organization"], summary="Update organization"),
)
class OrganizationViewSet(viewsets.ModelViewSet):
    queryset = Organization.objects.all()
    serializer_class = OrganizationSerializer
    http_method_names = ["get", "post", "patch", "head", "options"]
    search_fields = ("name",)

    def get_permissions(self):
        if self.action in ("list", "retrieve"):
            return [IsAuthenticatedIfAuthEnabled()]
        return [IsAdmin()]

    def get_queryset(self):
        qs = super().get_queryset()
        user = self.request.user
        if user.is_authenticated and user.role != User.Role.ADMIN:
            return qs.filter(pk=user.organization_id)
        if user.is_authenticated and user.role == User.Role.ADMIN and user.organization_id:
            # API admin sees own org unless staff superuser browsing all
            if not user.is_superuser:
                return qs.filter(pk=user.organization_id)
        return qs


@extend_schema_view(
    create=extend_schema(tags=["organization"], summary="Create facility under organization"),
    list=extend_schema(tags=["organization"], summary="List facilities for organization"),
    retrieve=extend_schema(tags=["organization"], summary="Get facility"),
    partial_update=extend_schema(tags=["organization"], summary="Update facility"),
)
class FacilityViewSet(NestedViewMixin, viewsets.ModelViewSet):
    queryset = Facility.objects.select_related("organization")
    serializer_class = FacilitySerializer
    http_method_names = ["get", "post", "patch", "head", "options"]
    parent_lookups = {"org_id": "organization_id"}
    search_fields = ("name", "code")

    def get_permissions(self):
        if self.action in ("list", "retrieve"):
            return [IsAuthenticatedIfAuthEnabled()]
        return [IsAdmin()]

    def get_serializer(self, *args, **kwargs):
        serializer = super().get_serializer(*args, **kwargs)
        if self.action in ("create", "partial_update") and "org_id" in self.kwargs:
            if hasattr(serializer, "fields") and "organization" in serializer.fields:
                serializer.fields["organization"].read_only = True
        return serializer

    def perform_create(self, serializer):
        serializer.save(organization_id=self.kwargs["org_id"])
