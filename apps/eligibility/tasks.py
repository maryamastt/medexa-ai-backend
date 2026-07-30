from celery import shared_task


@shared_task(name="eligibility.run_async")
def run_eligibility_async(claim_id: int):
    return {"claim_id": claim_id, "status": "stub"}
