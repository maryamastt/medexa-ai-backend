from celery import shared_task


@shared_task(name="agents.noop")
def agent_noop():
    return {"status": "stub"}
