# Apply Phase 0 schema fixes
# ===========================
#
# Prefer the SQL pack (authoritative LLD gap fixes):
#
#   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f migrations/schema_fixes/000_apply_all.sql
#   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f tests/schema_lld_assertions.sql
#
# Django models under apps/claims and apps/claim_submission were updated to match.
# Generate/apply Django migrations separately once DATABASE_URL / MIGRATOR_DATABASE_URL
# and dependencies (pgvector) are available:
#
#   python manage.py makemigrations claims claim_submission
#   python manage.py migrate
#
# Do not DROP/recreate live tables from validated_schema.sql.
