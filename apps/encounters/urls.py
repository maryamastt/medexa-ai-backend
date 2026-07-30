from django.urls import path

from apps.claims.views import (
    ClaimLineViewSet,
    ClaimStatusHistoryViewSet,
    EncounterClaimViewSet,
)
from apps.encounters.views import (
    AttestedCodeViewSet,
    ClinicalFactViewSet,
    EncounterViewSet,
    ProposedCodeViewSet,
)

encounter_list = EncounterViewSet.as_view({"get": "list", "post": "create"})
encounter_detail = EncounterViewSet.as_view(
    {"get": "retrieve", "patch": "partial_update"}
)
encounter_propose = EncounterViewSet.as_view({"post": "propose_codes_action"})
encounter_attest = EncounterViewSet.as_view({"post": "attest_action"})
encounter_generate_claim = EncounterViewSet.as_view({"post": "generate_claim_action"})

clinical_fact_list = ClinicalFactViewSet.as_view({"get": "list", "post": "create"})
clinical_fact_detail = ClinicalFactViewSet.as_view(
    {"get": "retrieve", "patch": "partial_update"}
)
proposed_code_list = ProposedCodeViewSet.as_view({"get": "list", "post": "create"})
proposed_code_detail = ProposedCodeViewSet.as_view(
    {"get": "retrieve", "patch": "partial_update"}
)
attested_code_list = AttestedCodeViewSet.as_view({"get": "list", "post": "create"})
attested_code_detail = AttestedCodeViewSet.as_view(
    {"get": "retrieve", "patch": "partial_update"}
)

claim_list = EncounterClaimViewSet.as_view({"get": "list", "post": "create"})
claim_detail = EncounterClaimViewSet.as_view(
    {"get": "retrieve", "patch": "partial_update"}
)
claim_line_list = ClaimLineViewSet.as_view({"get": "list", "post": "create"})
claim_line_detail = ClaimLineViewSet.as_view(
    {"get": "retrieve", "patch": "partial_update"}
)
status_history_list = ClaimStatusHistoryViewSet.as_view({"get": "list"})
status_history_detail = ClaimStatusHistoryViewSet.as_view({"get": "retrieve"})

urlpatterns = [
    path("", encounter_list, name="encounter-list"),
    path("<int:pk>/", encounter_detail, name="encounter-detail"),
    path("<int:pk>/propose-codes/", encounter_propose, name="encounter-propose-codes"),
    path("<int:pk>/attest/", encounter_attest, name="encounter-attest"),
    path(
        "<int:pk>/generate-claim/",
        encounter_generate_claim,
        name="encounter-generate-claim",
    ),
    # Nested clinical resources use encounter_id kwarg
    path(
        "<int:encounter_id>/clinical-fact/",
        clinical_fact_list,
        name="clinical-fact-list",
    ),
    path(
        "<int:encounter_id>/clinical-fact/<int:pk>/",
        clinical_fact_detail,
        name="clinical-fact-detail",
    ),
    path(
        "<int:encounter_id>/proposed-code/",
        proposed_code_list,
        name="proposed-code-list",
    ),
    path(
        "<int:encounter_id>/proposed-code/<int:pk>/",
        proposed_code_detail,
        name="proposed-code-detail",
    ),
    path(
        "<int:encounter_id>/attested-code/",
        attested_code_list,
        name="attested-code-list",
    ),
    path(
        "<int:encounter_id>/attested-code/<int:pk>/",
        attested_code_detail,
        name="attested-code-detail",
    ),
    path("<int:encounter_id>/claim/", claim_list, name="encounter-claim-list"),
    path(
        "<int:encounter_id>/claim/<int:pk>/",
        claim_detail,
        name="encounter-claim-detail",
    ),
    path(
        "<int:encounter_id>/claim/<int:claim_id>/claim-line/",
        claim_line_list,
        name="claim-line-list",
    ),
    path(
        "<int:encounter_id>/claim/<int:claim_id>/claim-line/<int:pk>/",
        claim_line_detail,
        name="claim-line-detail",
    ),
    path(
        "<int:encounter_id>/claim/<int:claim_id>/status-history/",
        status_history_list,
        name="claim-status-history-list",
    ),
    path(
        "<int:encounter_id>/claim/<int:claim_id>/status-history/<int:pk>/",
        status_history_detail,
        name="claim-status-history-detail",
    ),
]
