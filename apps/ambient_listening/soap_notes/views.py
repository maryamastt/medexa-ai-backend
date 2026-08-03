from django.core.exceptions import ValidationError as DjangoValidationError
from rest_framework.exceptions import ValidationError
from rest_framework.response import Response
from rest_framework.views import APIView

from . import soap_note_service
from .serializers import SoapNoteSerializer, SoapNoteUpdateSerializer


class SoapNoteGenerateView(APIView):
    """POST to trigger (mock) SOAP note generation for an encounter."""

    def post(self, request, id):
        note = soap_note_service.generate_soap_note(
            id, actor=request.data.get("actor", "system")
        )
        return Response(SoapNoteSerializer(note).data, status=201)


class SoapNoteDetailView(APIView):
    def get(self, request, id):
        note = soap_note_service.get_soap_note(id)
        return Response(SoapNoteSerializer(note).data)

    def patch(self, request, id):
        serializer = SoapNoteUpdateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        actor = data.pop("actor", "system")
        try:
            note = soap_note_service.update_soap_note(
                id, actor=actor, sections=data
            )
        except DjangoValidationError as exc:
            raise ValidationError(
                exc.message if hasattr(exc, "message") else list(exc.messages)
            ) from exc
        return Response(SoapNoteSerializer(note).data)
