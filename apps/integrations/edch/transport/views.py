"""WP-49 webhook view — HMAC auth, no Cognito JWT."""

from __future__ import annotations

from rest_framework import permissions, status
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.common.tenancy import set_tenant_context
from apps.integrations.edch.exceptions import EdchTransportError, EdchWebhookAuthError
from apps.integrations.edch.transport.webhooks import handle_webhook_request


class EdchWebhookView(APIView):
    authentication_classes = []
    permission_classes = [permissions.AllowAny]

    def post(self, request):
        try:
            receipt = handle_webhook_request(request)
        except EdchWebhookAuthError as exc:
            return Response({"error": str(exc)}, status=status.HTTP_401_UNAUTHORIZED)
        except EdchTransportError as exc:
            return Response({"error": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        tenant_id = request.headers.get("X-Medexa-Tenant-ID")
        if tenant_id:
            set_tenant_context(tenant_id)
        return Response(receipt.as_dict(), status=status.HTTP_200_OK)
