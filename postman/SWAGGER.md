# Swagger

- UI: http://127.0.0.1:8000/api/docs/
- Redoc: http://127.0.0.1:8000/api/redoc/
- OpenAPI JSON/YAML: http://127.0.0.1:8000/api/schema/

Regenerate checked-in schema from running code:

```bash
python manage.py spectacular --file openapi-schema.yml
```

## ALP-64 propose-codes

**Live (mounted):**

```
POST /api/encounters/{id}/propose-codes/
```

**Documented but not mounted** (stale Phase 1 nested surface):

```
POST /api/patient/{patient_id}/encounter/{id}/propose-codes/
```

Import live `/api/schema/` into Postman for the tagged request surface that matches the running URLConf. The checked-in `openapi-schema.yml` also documents the flat propose-codes route and marks the nested path as deprecated/not mounted.
