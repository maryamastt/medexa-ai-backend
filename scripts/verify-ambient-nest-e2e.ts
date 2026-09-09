/**
 * Headless FE↔BE Ambient contract check (same calls the UI makes via scribe-api).
 * Run: npx ts-node --transpile-only scripts/verify-ambient-nest-e2e.ts
 */
const BASE = process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://127.0.0.1:3000";
const TENANT = "11111111-1111-4111-8111-111111111111";
const ENCOUNTER = "55555555-5555-4555-8555-555555555555";
const PATIENT = "44444444-4444-4444-8444-444444444444";
const CLINICIAN = "33333333-3333-4333-8333-333333333333";

async function req(method: string, path: string, body?: unknown) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      "x-tenant-id": TENANT,
      "x-user-sub": "local-dev-clinician",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  console.log(`${method} ${path} → ${res.status}`);
  if (!res.ok) {
    console.log(json);
    throw new Error(`HTTP ${res.status}`);
  }
  return json as Record<string, unknown>;
}

async function main() {
  console.log(`Ambient Nest E2E against ${BASE}`);
  await req("GET", "/api/v1/ambient-listening/status");

  const start = (await req("POST", `/api/v1/encounters/${ENCOUNTER}/scribe/sessions`, {
    patientId: PATIENT,
    clinicianId: CLINICIAN,
    sessionType: "OUTPATIENT",
    consentReference: "consent-verify-e2e-001",
    locale: "en",
  })) as { sessionId: string };

  const sessionId = start.sessionId;
  console.log(`sessionId=${sessionId}`);

  await req("POST", `/api/v1/scribe/sessions/${sessionId}/complete`, {
    transcriptOverride:
      "Patient reports mild headache for two days. BP 120/80. Assessment tension headache. Plan rest and follow up.",
    durationSeconds: 30,
  });

  const got = (await req("GET", `/api/v1/scribe/sessions/${sessionId}`)) as {
    data: { status: string; soapNote?: { id: string; status: string } | null };
  };
  console.log(`status=${got.data.status} soap=${got.data.soapNote?.status ?? "null"}`);

  await req("PUT", `/api/v1/scribe/sessions/${sessionId}/soap-note`, {
    subjective: {
      chiefComplaint: "Mild headache x 2 days",
      historyOfIllness: "No fever",
    },
  });

  await req("POST", `/api/v1/scribe/sessions/${sessionId}/attest`, {
    clinicianId: CLINICIAN,
    signerLicenceId: "DHA-LIC-LOCAL-001",
  });

  const final = (await req("GET", `/api/v1/scribe/sessions/${sessionId}`)) as {
    data: {
      status: string;
      soapNote?: { isAttested?: boolean; status?: string } | null;
      codingSuggestions?: unknown;
    };
  };
  console.log(
    `final status=${final.data.status} attested=${final.data.soapNote?.isAttested} coding=${Boolean(final.data.codingSuggestions)}`,
  );

  try {
    await req("POST", `/api/v1/encounters/${ENCOUNTER}/scribe/sessions`, {
      patientId: PATIENT,
      clinicianId: CLINICIAN,
      sessionType: "OUTPATIENT",
      consentReference: "consent-verify-e2e-002",
      locale: "en",
    });
    console.log("second start unexpectedly succeeded (prior session already completed — OK)");
  } catch {
    console.log("second start rejected as expected if ACTIVE leftover (or succeeded after COMPLETED)");
  }

  console.log("Ambient Nest E2E OK");
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
