from django.urls import path

from apps.documents.views import DocumentViewSet

document_list = DocumentViewSet.as_view({"get": "list", "post": "create"})
document_detail = DocumentViewSet.as_view(
    {
        "get": "retrieve",
        "put": "update",
        "patch": "partial_update",
        "delete": "destroy",
    }
)

urlpatterns = [
    path("", document_list, name="document-list"),
    path("<int:pk>/", document_detail, name="document-detail"),
]
