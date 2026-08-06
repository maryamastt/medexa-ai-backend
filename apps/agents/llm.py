"""
Thin Groq chat helper for test LLM agents.

Uses stdlib urllib (no new deps). No-op when GROQ_API_KEY is unset.
"""

from __future__ import annotations

import json
import urllib.error
import urllib.request
from typing import Any

from django.conf import settings

GROQ_CHAT_URL = "https://api.groq.com/openai/v1/chat/completions"


def groq_configured() -> bool:
    return bool(settings.GROQ_API_KEY)


def complete(
    *,
    system: str,
    user: str,
    temperature: float = 0.0,
    timeout_s: float = 45.0,
) -> str:
    """
    Call Groq chat completions; return assistant message content.
    Raises RuntimeError on HTTP/API failure.
    """
    api_key = settings.GROQ_API_KEY
    if not api_key:
        raise RuntimeError("GROQ_API_KEY is not set")

    model = settings.GROQ_MODEL or "llama-3.3-70b-versatile"
    body: dict[str, Any] = {
        "model": model,
        "temperature": temperature,
        "response_format": {"type": "json_object"},
        "messages": [
            {"role": "system", "content": system},
            {"role": "user", "content": user},
        ],
    }
    req = urllib.request.Request(
        GROQ_CHAT_URL,
        data=json.dumps(body).encode("utf-8"),
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            # Cloudflare (error 1010) often blocks Python-urllib's default UA.
            "User-Agent": "MedexaRecon/1.0 (+https://localhost; Django test agent)",
            "Accept": "application/json",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout_s) as resp:
            raw = resp.read().decode("utf-8")
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")[:500]
        raise RuntimeError(f"Groq HTTP {exc.code}: {detail}") from exc
    except urllib.error.URLError as exc:
        raise RuntimeError(f"Groq request failed: {exc}") from exc

    data = json.loads(raw)
    try:
        return data["choices"][0]["message"]["content"]
    except (KeyError, IndexError, TypeError) as exc:
        raise RuntimeError(f"Unexpected Groq response shape: {raw[:300]}") from exc
