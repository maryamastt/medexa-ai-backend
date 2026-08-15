# Medexa backend — Hugging Face Docker Space (API only)
#
# Layout matches samsidd/medexa-ai-backend (Django project at repo root).
# Listens on 7860 for the Space proxy.
#
# Required Space secrets:
#   DATABASE_URL, DJANGO_SECRET_KEY, JWT_SIGNING_SECRET
# Optional:
#   MIGRATOR_DATABASE_URL, SEED_DEMO=1, CORS_ALLOWED_ORIGINS

FROM python:3.12-slim-bookworm

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PORT=7860 \
    DJANGO_DEBUG=False \
    DJANGO_ALLOWED_HOSTS=* \
    CELERY_TASK_ALWAYS_EAGER=1 \
    AUTH_REQUIRED=False

RUN apt-get update && apt-get install -y --no-install-recommends \
      curl \
      libpq5 \
    && rm -rf /var/lib/apt/lists/* \
    && useradd -m -u 1000 user

WORKDIR /app

COPY requirements.txt .
RUN pip install --upgrade pip && pip install -r requirements.txt

COPY . .
COPY docker/hf-entrypoint.sh /app/docker/hf-entrypoint.sh
RUN chmod +x /app/docker/hf-entrypoint.sh \
    && sed -i 's/\r$//' /app/docker/hf-entrypoint.sh \
    && chown -R user:user /app

USER user

EXPOSE 7860

HEALTHCHECK --interval=30s --timeout=5s --start-period=90s --retries=5 \
  CMD curl -fsS "http://127.0.0.1:${PORT:-7860}/api/schema/" >/dev/null || exit 1

ENTRYPOINT ["/app/docker/hf-entrypoint.sh"]
