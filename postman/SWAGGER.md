# Swagger

- UI: http://127.0.0.1:8000/api/docs/
- Redoc: http://127.0.0.1:8000/api/redoc/
- OpenAPI JSON/YAML: http://127.0.0.1:8000/api/schema/

Regenerate checked-in schema:

```bash
python manage.py spectacular --file openapi-schema.yml
```

Import that file (or the live `/api/schema/` URL) into Postman for a full, tagged request surface matching the nested routes.
