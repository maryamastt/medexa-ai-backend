"""
ASGI config for ambient_listening project.
"""

import os
import sys
from pathlib import Path

repo_root = Path(__file__).resolve().parents[3]
if str(repo_root) not in sys.path:
    sys.path.insert(0, str(repo_root))

from django.core.asgi import get_asgi_application

os.environ.setdefault(
    "DJANGO_SETTINGS_MODULE",
    "apps.ambient_listening.ambient_listening.settings",
)

application = get_asgi_application()
