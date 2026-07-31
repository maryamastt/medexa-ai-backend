from django.urls import path

from .views import (
    ApproveProposedCodeView,
    AttestedCodeListView,
    ProposeCodesView,
    ProposedCodeListView,
    RejectProposedCodeView,
)

urlpatterns = [
    path("clinical-facts/<str:id>/propose-codes/", ProposeCodesView.as_view(), name="propose-codes"),
    path("proposed-codes/", ProposedCodeListView.as_view(), name="proposed-code-list"),
    path("proposed-codes/<str:id>/approve/", ApproveProposedCodeView.as_view(), name="proposed-code-approve"),
    path("proposed-codes/<str:id>/reject/", RejectProposedCodeView.as_view(), name="proposed-code-reject"),
    path("attested-codes/", AttestedCodeListView.as_view(), name="attested-code-list"),
]
