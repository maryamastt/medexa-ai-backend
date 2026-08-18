#!/usr/bin/env bash
# Start Django (Gunicorn) then Next.js on $PORT (HF Spaces default 7860).
set -euo pipefail

cd /app/backend

: "${DJANGO_SECRET_KEY:?Set DJANGO_SECRET_KEY as a Space secret}"
: "${DATABASE_URL:?Set DATABASE_URL as a Space secret (Postgres)}"
: "${JWT_SIGNING_SECRET:?Set JWT_SIGNING_SECRET as a Space secret}"

export DJANGO_ALLOWED_HOSTS="${DJANGO_ALLOWED_HOSTS:-*}"
export CELERY_TASK_ALWAYS_EAGER="${CELERY_TASK_ALWAYS_EAGER:-1}"
export AUTH_REQUIRED="${AUTH_REQUIRED:-False}"

echo "[medexa] migrate…"
python manage.py migrate --noinput

RUNTIME_ENV="/app/frontend/public/runtime-env.js"
if [[ "${SEED_DEMO:-1}" == "1" ]]; then
  echo "[medexa] seed dictionaries & full RCM demo suite…"
  python manage.py seed_dictionaries || true
  python manage.py seed_rcm_demo --prefix "${SEED_PREFIX:-DEMO}" || true
  # Capture the Bearer line the command prints (last non-empty JWT-looking line).
  SEED_OUT="$(python manage.py seed_recon_demo --prefix "${SEED_PREFIX:-HF}" 2>&1 | tee /dev/stderr)" || true
  TOKEN="$(printf '%s\n' "$SEED_OUT" | grep -Eo 'eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+' | tail -n1 || true)"
  if [[ -n "${TOKEN}" ]]; then
    printf 'window.__MEDEXA_API_TOKEN__=%s;\n' "$(python -c "import json,sys; print(json.dumps(sys.argv[1]))" "$TOKEN")" >"$RUNTIME_ENV"
    echo "[medexa] wrote runtime JWT for the UI"
  else
    printf 'window.__MEDEXA_API_TOKEN__="";\n' >"$RUNTIME_ENV"
    echo "[medexa] warn: seed ran but no JWT was printed (is JWT_SIGNING_SECRET set?)"
  fi
else
  # Allow injecting a pre-minted token via Space secret API_DEV_TOKEN at runtime.
  TOKEN="${API_DEV_TOKEN:-}"
  printf 'window.__MEDEXA_API_TOKEN__=%s;\n' "$(python -c "import json,sys; print(json.dumps(sys.argv[1]))" "$TOKEN")" >"$RUNTIME_ENV"
fi

echo "[medexa] gunicorn on 127.0.0.1:8000…"
gunicorn config.wsgi:application \
  --bind 127.0.0.1:8000 \
  --workers "${WEB_CONCURRENCY:-2}" \
  --timeout 120 \
  --access-logfile - \
  --error-logfile - &

# Wait until the API accepts connections before opening the UI port to HF.
for i in $(seq 1 60); do
  if curl -fsS "http://127.0.0.1:8000/api/schema/" >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

echo "[medexa] next.js on 0.0.0.0:${PORT:-7860}…"
cd /app/frontend
export PORT="${PORT:-7860}"
export HOSTNAME="${HOSTNAME:-0.0.0.0}"
exec node server.js
