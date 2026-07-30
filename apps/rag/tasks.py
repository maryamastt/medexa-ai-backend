from celery import shared_task


@shared_task(name="rag.embed_document_async")
def embed_document_async(document_id: int):
    return {"document_id": document_id, "status": "stub"}
