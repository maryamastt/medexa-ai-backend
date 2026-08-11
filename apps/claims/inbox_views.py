"""Inbox removed — no InboxItem in target schema."""

from rest_framework import status, viewsets
from rest_framework.response import Response


class InboxItemViewSet(viewsets.ViewSet):
    """Stub: InboxItem deleted in schema rewrite."""

    def list(self, request, *args, **kwargs):
        return Response([], status=status.HTTP_200_OK)

    def retrieve(self, request, *args, **kwargs):
        return Response(
            {"detail": "Inbox was removed in the schema rewrite."},
            status=status.HTTP_410_GONE,
        )
