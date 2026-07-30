from django.contrib import admin

from apps.rag.models import EmbeddingChunk, KnowledgeDocument


class EmbeddingChunkInline(admin.TabularInline):
    model = EmbeddingChunk
    extra = 0
    exclude = ("embedding",)


@admin.register(KnowledgeDocument)
class KnowledgeDocumentAdmin(admin.ModelAdmin):
    list_display = ("id", "title", "doc_type", "organization", "is_active")
    search_fields = ("title", "source_name")
    list_filter = ("doc_type", "is_active")
    raw_id_fields = ("organization",)
    inlines = [EmbeddingChunkInline]


@admin.register(EmbeddingChunk)
class EmbeddingChunkAdmin(admin.ModelAdmin):
    list_display = ("id", "document", "chunk_index", "embedding_model")
    raw_id_fields = ("document",)
    exclude = ("embedding",)
