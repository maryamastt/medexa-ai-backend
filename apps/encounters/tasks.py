from celery import shared_task


@shared_task(name="encounters.propose_codes_async")
def propose_codes_async(encounter_id: int, codes: list, facts: list | None = None):
    """Celery hook stub — call sync propose_codes in worker later."""
    return {"encounter_id": encounter_id, "status": "stub"}
