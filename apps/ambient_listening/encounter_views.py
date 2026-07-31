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
            "primary_language_hint",
            "started_at",
            "ended_at",
            "created_at",
            "updated_at",
        ]
        read_only_fields = [
            "id",
            "display_code",
            "status",
            "started_at",
            "ended_at",
            "created_at",
            "updated_at",
        ]


class EncounterStatusUpdateSerializer(serializers.Serializer):
    status = serializers.ChoiceField(choices=Encounter.Status.choices)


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
        encounter = services.update_encounter_status(
            id, new_status=serializer.validated_data["status"], actor=actor
        )
        return Response(EncounterSerializer(encounter).data)
