BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
LOCK TABLE public.model_invocation_log IN SHARE MODE;
LOCK TABLE public.provenance IN ACCESS EXCLUSIVE MODE;
DO $provenance_uuid$
DECLARE
  source_type oid;
  source_attnum smallint;
  rows_before bigint;
  nonnull_before bigint;
  refs_before numeric;
  rows_after bigint;
  nonnull_after bigint;
  refs_after numeric;
BEGIN
  -- Exact nullable base type only: no defaults, domains, identity or generated data.
  SELECT a.atttypid, a.attnum INTO source_type, source_attnum
  FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_class t ON t.oid = a.attrelid
  WHERE t.oid = 'public.provenance'::regclass AND t.relkind = 'r'
    AND a.attname = 'model_invocation_id' AND NOT a.attisdropped
    AND NOT a.attnotnull AND NOT a.atthasdef AND a.attgenerated = '' AND a.attidentity = '';
  IF source_type IS NULL OR source_type NOT IN ('pg_catalog.text'::regtype, 'pg_catalog.uuid'::regtype) THEN
    RAISE EXCEPTION 'Unsupported provenance.model_invocation_id physical shape';
  END IF;
  IF source_type = 'pg_catalog.uuid'::regtype THEN RETURN; END IF;

  -- Locks above are held to commit. Force a new execution-time authority check.
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_class t CROSS JOIN pg_catalog.pg_roles r
    WHERE t.oid IN ('public.provenance'::regclass, 'public.model_invocation_log'::regclass)
      AND r.rolname = current_user
      AND (NOT pg_catalog.has_table_privilege(t.oid, 'SELECT')
        OR NOT (r.rolsuper OR pg_catalog.pg_has_role(current_user, t.relowner, 'USAGE'))
        OR NOT (r.rolsuper OR r.rolbypassrls OR NOT t.relrowsecurity
          OR (pg_catalog.pg_has_role(current_user, t.relowner, 'USAGE') AND NOT t.relforcerowsecurity)))
  ) THEN RAISE EXCEPTION 'Provenance conversion requires authoritative visibility and ownership'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute a
    WHERE a.attrelid = 'public.model_invocation_log'::regclass AND a.attname = 'id'
      AND a.atttypid = 'pg_catalog.uuid'::regtype AND a.attnotnull AND NOT a.attisdropped
      AND a.attgenerated = '' AND a.attidentity = ''
      AND EXISTS (SELECT 1 FROM pg_catalog.pg_index i
        WHERE i.indrelid = a.attrelid AND i.indisunique AND i.indisvalid AND i.indisready AND i.indimmediate
          AND i.indnatts = 1 AND i.indnkeyatts = 1 AND i.indkey[0] = a.attnum
          AND i.indpred IS NULL AND i.indexprs IS NULL)
  ) THEN RAISE EXCEPTION 'Referenced UUID key is not valid and immediate'; END IF;
  -- Any existing column dependency requires separate review; no implicit rebuilds.
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_depend d
    WHERE d.refclassid = 'pg_catalog.pg_class'::regclass AND d.refobjid = 'public.provenance'::regclass
      AND d.refobjsubid = source_attnum) THEN
    RAISE EXCEPTION 'Provenance column dependencies require review';
  END IF;
  IF pg_catalog.to_regprocedure('pg_catalog.pg_input_is_valid(text,text)') IS NULL THEN
    RAISE EXCEPTION 'UUID input validator unavailable';
  END IF;
  IF EXISTS (SELECT 1 FROM public.provenance
    WHERE model_invocation_id IS NOT NULL
      AND pg_catalog.pg_input_is_valid(model_invocation_id, 'pg_catalog.uuid') IS DISTINCT FROM TRUE) THEN
    RAISE EXCEPTION 'Invalid provenance UUID reference';
  END IF;
  IF EXISTS (SELECT 1 FROM public.provenance p WHERE p.model_invocation_id IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM public.model_invocation_log m WHERE m.id = p.model_invocation_id::uuid)) THEN
    RAISE EXCEPTION 'Orphan provenance UUID reference';
  END IF;
  IF EXISTS (SELECT 1 FROM public.provenance p JOIN public.model_invocation_log m ON m.id = p.model_invocation_id::uuid
    WHERE m.tenant_id IS DISTINCT FROM p.tenant_id) THEN
    RAISE EXCEPTION 'Cross-tenant provenance UUID reference';
  END IF;
  -- Compare the full logical rows (with UUID-normalized references), without returning values.
  SELECT count(*), count(p.model_invocation_id),
    coalesce(sum(pg_catalog.hashtextextended((to_jsonb(p) || jsonb_build_object('model_invocation_id', p.model_invocation_id::uuid))::text, 0)::numeric), 0)
    INTO rows_before, nonnull_before, refs_before FROM public.provenance p;

  ALTER TABLE public.provenance ALTER COLUMN model_invocation_id TYPE UUID USING model_invocation_id::uuid;

  SELECT count(*), count(p.model_invocation_id),
    coalesce(sum(pg_catalog.hashtextextended(to_jsonb(p)::text, 0)::numeric), 0)
    INTO rows_after, nonnull_after, refs_after FROM public.provenance p;
  IF rows_before IS DISTINCT FROM rows_after OR nonnull_before IS DISTINCT FROM nonnull_after OR refs_before IS DISTINCT FROM refs_after THEN
    RAISE EXCEPTION 'Provenance row/reference preservation check failed';
  END IF;
END
$provenance_uuid$;
COMMIT;
