#!/usr/bin/env bash
# Gunicorn on $PORT (HF Spaces default 7860).
set -euo pipefail

cd /app

: "${DJANGO_SECRET_KEY:?Set DJANGO_SECRET_KEY as a Space secret}"
: "${DATABASE_URL:?Set DATABASE_URL as a Space secret (Postgres)}"
: "${JWT_SIGNING_SECRET:?Set JWT_SIGNING_SECRET as a Space secret}"

export DJANGO_ALLOWED_HOSTS="${DJANGO_ALLOWED_HOSTS:-*}"
export CELERY_TASK_ALWAYS_EAGER="${CELERY_TASK_ALWAYS_EAGER:-1}"
export AUTH_REQUIRED="${AUTH_REQUIRED:-False}"

echo "[medexa] migrate…"
python manage.py migrate --noinput

RUNTIME_ENV="/app/frontend/public/runtime-env.js"
mkdir -p "$(dirname "$RUNTIME_ENV")" || true
if [[ "${SEED_DEMO:-1}" == "1" ]]; then
  echo "[medexa] seed dictionaries & full RCM demo suite…"
  python manage.py seed_dictionaries || true
  python manage.py seed_rcm_demo --prefix "${SEED_PREFIX:-DEMO}" || true
  python manage.py seed_preauth_demo --assess || true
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

# Optional: seed Pre-Auth A/B/C without full recon demo.
if [[ "${SEED_PREAUTH_DEMO:-0}" == "1" && "${SEED_DEMO:-0}" != "1" ]]; then
  echo "[medexa] seed_preauth_demo --assess…"
  python manage.py seed_preauth_demo --assess || true
fi

# Optional: seed deterministic Eligibility QA tenant/user/patients.
if [[ "${SEED_ELIGIBILITY_QA:-0}" == "1" ]]; then
  echo "[medexa] seed_eligibility_qa..."
  python manage.py seed_eligibility_qa \
    --tenant-slug "${MOCK_AUTH_TENANT_SLUG:-eligibility-qa}"
fi


echo "[medexa] gunicorn on 0.0.0.0:${PORT:-7860}…"
exec gunicorn config.wsgi:application \
  --bind "0.0.0.0:${PORT:-7860}" \
  --workers "${WEB_CONCURRENCY:-2}" \
  --timeout 120 \
  --access-logfile - \
  --error-logfile -
