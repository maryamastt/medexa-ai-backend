from rest_framework.response import Response
from rest_framework.views import APIView

from apps.ambient_listening.ambient_listening.response_shapes import enveloped_list

from . import clinical_fact_service
from .serializers import ClinicalFactSerializer


class ExtractFactsView(APIView):
    """POST here to trigger (mock) fact extraction from one transcript segment."""

    def post(self, request, id):
        fact = clinical_fact_service.extract_facts_from_transcript(
            id, actor=request.data.get("actor", "system")
        )
        return Response(ClinicalFactSerializer(fact).data, status=201)


class ClinicalFactListCreateView(APIView):
    def get(self, request):
        encounter_id = request.query_params.get("encounter_id")
        facts = clinical_fact_service.list_clinical_facts(encounter_id=encounter_id)
        data = ClinicalFactSerializer(facts, many=True).data
        if encounter_id:
            return Response(
                enveloped_list(
                    filter_field="encounter_id",
                    filter_value=encounter_id,
                    resource_name="clinical_facts",
                    items=data,
                    strip_fields=("encounter",),
                )
            )
        return Response(data)

    def post(self, request):
        fact = clinical_fact_service.save_clinical_fact(
            encounter_id=request.data["encounter"],
            fact_text=request.data["fact_text"],
            transcript_segment_ids=request.data.get("transcript_segments"),
            normalized_text=request.data.get("normalized_text"),
            negation=request.data.get("negation", "positive"),
            experiencer=request.data.get("experiencer", "patient"),
            timing=request.data.get("timing", "current"),
            source_language=request.data.get("source_language", "en"),
            extracted_by=request.data.get("extracted_by", "manual"),
            actor=request.data.get("actor", "system"),
        )
        return Response(ClinicalFactSerializer(fact).data, status=201)
