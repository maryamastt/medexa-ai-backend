from django.urls import path

from apps.claims.views import PayerViewSet

payer_list = PayerViewSet.as_view({"get": "list", "post": "create"})
payer_detail = PayerViewSet.as_view({"get": "retrieve", "patch": "partial_update"})

urlpatterns = [
    path("", payer_list, name="payer-list"),
    path("<int:pk>/", payer_detail, name="payer-detail"),
]
