-- Local dev DB for node-medexa-backend (matches .env DATABASE_URL).
-- Run as postgres superuser:
--   psql -U postgres -h localhost -f scripts/setup-local-db.sql

CREATE USER medexa WITH PASSWORD 'medexa';
CREATE DATABASE medexa OWNER medexa;
GRANT ALL PRIVILEGES ON DATABASE medexa TO medexa;
