import os

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings")

import django

django.setup()

from django.urls import get_resolver


def walk(patterns, prefix=""):
    for p in patterns:
        route = str(p.pattern)
        full = prefix + route
        if hasattr(p, "url_patterns"):
            walk(p.url_patterns, full)
        else:
            print(full)


walk(get_resolver().url_patterns)
