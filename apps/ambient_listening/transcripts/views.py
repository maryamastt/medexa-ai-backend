from rest_framework.response import Response
from rest_framework.views import APIView

from apps.ambient_listening.ambient_listening.response_shapes import enveloped_list

from . import transcript_service
from .serializers import TranscriptSegmentSerializer


class TranscribeAudioSegmentView(APIView):
    """POST here to trigger (mock) transcription of one audio segment."""

    def post(self, request, id):
        transcript = transcript_service.transcribe_audio_segment(
            id, actor=request.data.get("actor", "system")
        )
        return Response(TranscriptSegmentSerializer(transcript).data, status=201)


class TranscriptSegmentListCreateView(APIView):
    def get(self, request):
        encounter_id = request.query_params.get("encounter_id")
        audio_segment_id = request.query_params.get("audio_segment_id")
        transcripts = transcript_service.list_transcript_segments(
            encounter_id=encounter_id,
            audio_segment_id=audio_segment_id,
        )
        data = TranscriptSegmentSerializer(transcripts, many=True).data

        # Envelope only when exactly one single-id filter is applied.
        if encounter_id and not audio_segment_id:
            return Response(
                enveloped_list(
                    filter_field="encounter_id",
                    filter_value=encounter_id,
                    resource_name="transcript_segments",
                    items=data,
                    # No encounter field on items; keep per-item audio_segment.
                    strip_fields=(),
                )
            )
        if audio_segment_id and not encounter_id:
            return Response(
                enveloped_list(
                    filter_field="audio_segment_id",
                    filter_value=audio_segment_id,
                    resource_name="transcript_segments",
                    items=data,
                    strip_fields=("audio_segment",),
                )
            )
        return Response(data)

    def post(self, request):
        transcript = transcript_service.save_transcript_segment(
            audio_segment_id=request.data["audio_segment"],
            text=request.data["text"],
            language_detected=request.data.get("language_detected", "en"),
            speaker_label=request.data.get("speaker_label", "unknown"),
            asr_confidence=request.data.get("asr_confidence"),
            model_version=request.data.get("model_version", "manual"),
            actor=request.data.get("actor", "system"),
        )
        return Response(TranscriptSegmentSerializer(transcript).data, status=201)
