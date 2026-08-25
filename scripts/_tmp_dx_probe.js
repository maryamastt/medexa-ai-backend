const { randomUUID } = require("crypto");

const BASE = "http://localhost:3000";
const TENANT = "ac946e7c-2d90-4443-941a-4c7f45258bc4";
const USER = "test-dev-user";
const PATIENT = "a11a1111-1111-4111-8111-111111111111";

async function call(method, pathName, body, extra = {}) {
  const headers = {
    "x-tenant-id": TENANT,
    "x-user-sub": USER,
    Accept: "application/json",
    ...extra,
  };
  const init = { method, headers };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    headers["Idempotency-Key"] = randomUUID();
    init.body = JSON.stringify(body);
  }
  const res = await fetch(`${BASE}${pathName}`, init);
  const text = await res.text();
  return { status: res.status, text, etag: res.headers.get("etag") };
}

(async () => {
  const create = await call("POST", "/api/v1/encounters", {
    patientId: PATIENT,
    class: "OUTPATIENT",
    facilityId: "DHA-F-0001009",
    clinician: "DHA-P-1234567",
    period: { start: new Date().toISOString() },
  });
  console.log("create", create.status, create.text.slice(0, 300));
  const j = JSON.parse(create.text);
  const dx = await call(
    "PUT",
    `/api/v1/encounters/${j.id}/diagnoses`,
    {
      diagnoses: [
        { type: "PRINCIPAL", code: "J06.9", description: "URI", ordinal: 1 },
      ],
    },
    { "If-Match": String(j.version ?? 1) },
  );
  console.log("diagnoses FULL:\n", dx.text);
})();
