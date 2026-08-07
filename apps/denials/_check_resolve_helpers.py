"""ponytail: assert-based self-check. Run: python -m apps.denials._check_resolve_helpers"""

import django
from django.conf import settings

if not settings.configured:
    import os

    os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings")
    django.setup()

from apps.denials.services import _handoff_id_from_denial_number


def main() -> None:
    assert _handoff_id_from_denial_number("APL-RECON-42") == 42
    assert _handoff_id_from_denial_number("APL-3012") is None
    assert _handoff_id_from_denial_number("APL-RECON-x") is None
    print("ok")


if __name__ == "__main__":
    main()
