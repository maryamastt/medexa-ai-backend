from celery import shared_task


@shared_task(name="preauth.run_async")
def run_preauth_async(claim_id: int):
    return {"claim_id": claim_id, "status": "stub"}
