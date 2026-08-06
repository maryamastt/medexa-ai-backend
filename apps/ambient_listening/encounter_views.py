from rest_framework import serializers
from rest_framework.generics import ListCreateAPIView, RetrieveAPIView
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.ambient_listening import services
from apps.ambient_listening.ambient_listening.display_codes import resolve
from apps.encounters.models import Encounter


class EncounterSerializer(serializers.ModelSerializer):
    display_code = serializers.CharField(read_only=True)

    class Meta:
        model = Encounter
        fields = [
            "id",
            "display_code",
            "organization",
            "facility",
            "patient",
            "clinician",
            "care_setting",
            "encounter_date",
            "status",
            "transcript",
            "started_at",
            "ended_at",
            "created_at",
            "updated_at",
        ]
        read_only_fields = [
            "id",
            "display_code",
            "status",
            "transcript",
            "started_at",
            "ended_at",
            "created_at",
            "updated_at",
        ]


class EncounterStatusUpdateSerializer(serializers.Serializer):
    status = serializers.ChoiceField(choices=Encounter.Status.choices)


class EncounterTranscriptSerializer(serializers.Serializer):
    transcript = serializers.CharField(allow_blank=False)
    actor = serializers.CharField(required=False, default="system")


class EncounterListCreateView(ListCreateAPIView):
    serializer_class = EncounterSerializer

    def get_queryset(self):
        return services.list_encounters(
            clinician_id=self.request.query_params.get("clinician_id"),
            status=self.request.query_params.get("status"),
        )

    def perform_create(self, serializer):
        encounter = services.create_encounter(**serializer.validated_data)
        serializer.instance = encounter


class EncounterDetailView(RetrieveAPIView):
    serializer_class = EncounterSerializer
    queryset = Encounter.objects.all()
    lookup_field = "id"

    def get_object(self):
        return resolve(Encounter, self.kwargs[self.lookup_field])


class EncounterStatusUpdateView(APIView):
    def patch(self, request, id):
        serializer = EncounterStatusUpdateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        actor = request.data.get("actor", "system")
        try:
            encounter = services.update_encounter_status(
                id, new_status=serializer.validated_data["status"], actor=actor
            )
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=400)
        return Response(EncounterSerializer(encounter).data)


class EncounterTranscriptUpdateView(APIView):
    """PUT/PATCH full consultation transcript onto the encounter (session end / import)."""

    def put(self, request, id):
        return self._save(request, id)

    def patch(self, request, id):
        return self._save(request, id)

    def _save(self, request, id):
        serializer = EncounterTranscriptSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        encounter = services.save_encounter_transcript(
            id,
            transcript=serializer.validated_data["transcript"],
            actor=serializer.validated_data.get("actor", "system"),
        )
        return Response(EncounterSerializer(encounter).data)
