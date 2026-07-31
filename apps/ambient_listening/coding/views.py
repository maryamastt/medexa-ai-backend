from rest_framework.response import Response
from rest_framework.views import APIView

from apps.ambient_listening.ambient_listening.response_shapes import enveloped_list

from . import coding_service
from .serializers import (
    AttestedCodeSerializer,
    CodeDecisionSerializer,
    ProposedCodeSerializer,
)


class ProposeCodesView(APIView):
    """POST here to trigger (mock) code proposal for one clinical fact."""

    def post(self, request, id):
        proposals = coding_service.propose_codes_for_fact(
            id, actor=request.data.get("actor", "system")
        )
        return Response(ProposedCodeSerializer(proposals, many=True).data, status=201)


class ProposedCodeListView(APIView):
    def get(self, request):
        encounter_id = request.query_params.get("encounter_id")
        proposals = coding_service.list_proposed_codes(encounter_id=encounter_id)
        data = ProposedCodeSerializer(proposals, many=True).data
        if encounter_id:
            return Response(
                enveloped_list(
                    filter_field="encounter_id",
                    filter_value=encounter_id,
                    resource_name="proposed_codes",
                    items=data,
                    strip_fields=("encounter",),
                )
            )
        return Response(data)


class ApproveProposedCodeView(APIView):
    def post(self, request, id):
        serializer = CodeDecisionSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        proposal, attested = coding_service.decide_proposed_code(
            id, decision="approved", **serializer.validated_data
        )
        return Response({
            "proposed_code": ProposedCodeSerializer(proposal).data,
            "attested_code": AttestedCodeSerializer(attested).data if attested else None,
        })


class RejectProposedCodeView(APIView):
    def post(self, request, id):
        serializer = CodeDecisionSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        proposal, _ = coding_service.decide_proposed_code(
            id, decision="rejected", **serializer.validated_data
        )
        return Response({"proposed_code": ProposedCodeSerializer(proposal).data})


class AttestedCodeListView(APIView):
    def get(self, request):
        encounter_id = request.query_params.get("encounter_id")
        attested = coding_service.list_attested_codes(encounter_id=encounter_id)
        data = AttestedCodeSerializer(attested, many=True).data
        if encounter_id:
            return Response(
                enveloped_list(
                    filter_field="encounter_id",
                    filter_value=encounter_id,
                    resource_name="attested_codes",
                    items=data,
                    strip_fields=("encounter",),
                )
            )
        return Response(data)
