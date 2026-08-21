"""
Celery application.

The CELERY_* settings existed before any app object did, so nothing was
actually dispatched. Wiring it here lets the endpoints that the API
Specification requires to be asynchronous (§3.10 — anything invoking an agent,
the AI layer, or the DHPO adapter) return 202 with a real status resource.
"""
from __future__ import annotations

import os

from celery import Celery

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings")

app = Celery("medexa")
app.config_from_object("django.conf:settings", namespace="CELERY")
app.autodiscover_tasks()
