from rest_framework.generics import ListCreateAPIView, RetrieveAPIView
from rest_framework.response import Response
from rest_framework.views import APIView

from ambient_listening.display_codes import resolve

from . import encounter_service
from .models import Encounter
from .serializers import EncounterSerializer, EncounterStatusUpdateSerializer


class EncounterListCreateView(ListCreateAPIView):
    serializer_class = EncounterSerializer

    def get_queryset(self):
        return encounter_service.list_encounters(
            clinician_id=self.request.query_params.get("clinician_id"),
            status=self.request.query_params.get("status"),
        )

    def perform_create(self, serializer):
        encounter = encounter_service.create_encounter(**serializer.validated_data)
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
        encounter = encounter_service.update_status(
            id, new_status=serializer.validated_data["status"], actor=actor
        )
        return Response(EncounterSerializer(encounter).data)
