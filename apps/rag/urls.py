from django.urls import path

from apps.rag.views import EmbeddingChunkViewSet, KnowledgeDocumentViewSet

doc_list = KnowledgeDocumentViewSet.as_view(
    {"get": "list", "post": "create"}
)
doc_detail = KnowledgeDocumentViewSet.as_view(
    {
        "get": "retrieve",
        "put": "update",
        "patch": "partial_update",
        "delete": "destroy",
    }
)
doc_search = KnowledgeDocumentViewSet.as_view({"post": "search"})

chunk_list = EmbeddingChunkViewSet.as_view({"get": "list"})
chunk_detail = EmbeddingChunkViewSet.as_view({"get": "retrieve"})

urlpatterns = [
    path("", doc_list, name="knowledge-document-list"),
    path("search/", doc_search, name="knowledge-document-search"),
    path("<int:pk>/", doc_detail, name="knowledge-document-detail"),
]

chunk_urlpatterns = [
    path("", chunk_list, name="embedding-chunk-list"),
    path("<int:pk>/", chunk_detail, name="embedding-chunk-detail"),
]
