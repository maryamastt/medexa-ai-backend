# Medexa — Hugging Face Docker Space
#
# Builds the Next.js UI + Django API into one image. The Space proxy hits
# port 7860 (Next); Next rewrites /api/* to Gunicorn on 127.0.0.1:8000.
#
# Required Space secrets (Settings → Variables and secrets):
#   DATABASE_URL          postgres://…  (Supabase or any Postgres with pgcrypto/citext)
#   DJANGO_SECRET_KEY
#   JWT_SIGNING_SECRET
# Optional:
#   MIGRATOR_DATABASE_URL  superuser URL if the app role cannot migrate
#   SEED_DEMO=1            seed recon demo cases + write runtime JWT for the UI
#   API_DEV_TOKEN          pre-minted Bearer if you skip SEED_DEMO
#   CORS_ALLOWED_ORIGINS   https://<space>.hf.space

FROM node:22-bookworm AS frontend-build
WORKDIR /app/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
# Same-origin /api so the browser never needs the Space hostname baked in.
ENV DOCKER_BUILD=1
ENV NEXT_PUBLIC_API_BASE_URL=/api
RUN npm run build

FROM python:3.12-slim-bookworm AS runtime
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PORT=7860 \
    HOSTNAME=0.0.0.0 \
    DJANGO_DEBUG=False \
    DJANGO_ALLOWED_HOSTS=* \
    CELERY_TASK_ALWAYS_EAGER=1 \
    AUTH_REQUIRED=False

RUN apt-get update && apt-get install -y --no-install-recommends \
      curl \
      libpq5 \
    && rm -rf /var/lib/apt/lists/*

# Node runtime only (no npm) — enough to run the Next standalone server.
COPY --from=frontend-build /usr/local/bin/node /usr/local/bin/node

# HF Spaces expect a non-root user with uid 1000.
RUN useradd -m -u 1000 user
WORKDIR /app

COPY backend/requirements.txt /app/backend/requirements.txt
RUN pip install --upgrade pip && pip install -r /app/backend/requirements.txt

COPY backend/ /app/backend/
COPY docker/hf-entrypoint.sh /app/docker/hf-entrypoint.sh
RUN chmod +x /app/docker/hf-entrypoint.sh \
    && sed -i 's/\r$//' /app/docker/hf-entrypoint.sh

# Next standalone server + static assets
COPY --from=frontend-build /app/frontend/.next/standalone /app/frontend/
COPY --from=frontend-build /app/frontend/.next/static /app/frontend/.next/static
COPY --from=frontend-build /app/frontend/public /app/frontend/public

RUN chown -R user:user /app
USER user

WORKDIR /app/backend
EXPOSE 7860

HEALTHCHECK --interval=30s --timeout=5s --start-period=90s --retries=5 \
  CMD curl -fsS "http://127.0.0.1:${PORT:-7860}/" >/dev/null || exit 1

ENTRYPOINT ["/app/docker/hf-entrypoint.sh"]
