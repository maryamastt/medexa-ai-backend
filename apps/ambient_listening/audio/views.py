from rest_framework.parsers import FormParser, MultiPartParser
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.ambient_listening.ambient_listening.response_shapes import enveloped_list

from . import audio_service
from .serializers import (
    AudioSegmentSerializer,
    AudioSessionSerializer,
    AudioSessionStatusUpdateSerializer,
)


class AudioSessionCreateView(APIView):
    def post(self, request):
        session = audio_service.start_session(
            encounter_id=request.data["encounter"],
            device_info=request.data.get("device_info"),
            actor=request.data.get("actor", "system"),
        )
        return Response(AudioSessionSerializer(session).data, status=201)


class AudioSessionStatusUpdateView(APIView):
    def patch(self, request, id):
        serializer = AudioSessionStatusUpdateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        session = audio_service.update_session_status(
            id, new_status=serializer.validated_data["status"],
            actor=request.data.get("actor", "system"),
        )
        return Response(AudioSessionSerializer(session).data)


class AudioSegmentListCreateView(APIView):
    parser_classes = [MultiPartParser, FormParser]

    def get(self, request, id):
        segments = audio_service.list_segments(id)
        data = AudioSegmentSerializer(segments, many=True).data
        return Response(
            enveloped_list(
                filter_field="audio_session_id",
                filter_value=id,
                resource_name="audio_segments",
                items=data,
                strip_fields=("audio_session",),
            )
        )

    def post(self, request, id):
        """
        Real file upload (multipart/form-data): field 'audio_file' is the
        actual audio bytes. sequence_number and storage_path are no longer
        client-supplied -- the server assigns them.

        Local disk storage for now (foundation stage). Swapping to Azure
        Blob Storage later is a settings.py change only (django-storages'
        azure backend) -- this view and audio_service.upload_segment don't
        need to change.
        """
        segment = audio_service.upload_segment(
            id,
            audio_file=request.FILES["audio_file"],
            start_offset_ms=request.data["start_offset_ms"],
            end_offset_ms=request.data["end_offset_ms"],
            duration_ms=request.data["duration_ms"],
            actor=request.data.get("actor", "system"),
        )
        return Response(AudioSegmentSerializer(segment).data, status=201)
