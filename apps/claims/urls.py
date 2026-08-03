from django.urls import path

from apps.claims.inbox_views import InboxItemViewSet
from apps.claims.views import PayerViewSet

payer_list = PayerViewSet.as_view({"get": "list", "post": "create"})
payer_detail = PayerViewSet.as_view({"get": "retrieve", "patch": "partial_update"})
inbox_list = InboxItemViewSet.as_view({"get": "list"})
inbox_detail = InboxItemViewSet.as_view({"get": "retrieve"})

urlpatterns = [
    path("", payer_list, name="payer-list"),
    path("<int:pk>/", payer_detail, name="payer-detail"),
]

inbox_urlpatterns = [
    path("", inbox_list, name="inbox-list"),
    path("<int:pk>/", inbox_detail, name="inbox-detail"),
]
