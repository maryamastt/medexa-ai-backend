/**
 * OAuth2 scope vocabulary — API Specification §3 (Authentication & Authorization).
 *
 * Core CS: a closed vocabulary. Handlers reference `Scope.*`, never a string
 * literal, so a typo is a compile error rather than a silently unenforced
 * permission. This is the same reasoning that makes `rule-enums.ts` the single
 * source of truth for domain values.
 */
export enum Scope {
  // ---- Pre-authorization (API Spec §5.6 / §5.10) ----
  PREAUTH_READ = 'preauth:read',
  PREAUTH_WRITE = 'preauth:write',
  /**
   * Running the assessment. The API Specification names this scope on
   * `POST /orders/{orderId}/authorization/assess`, distinct from :write, which
   * covers mutating an existing request. Granted wherever :write is, so adding
   * it widens no principal's authority — it only lets the canonical routes
   * declare the scope the contract says they declare.
   */
  PREAUTH_RUN = 'preauth:run',
  /** Separate from :write — releasing a packet to a payer is not the same authority. */
  PREAUTH_SUBMIT = 'preauth:submit',

  /**
   * The specification's name for "may place a transaction on the DHPO wire".
   *
   * API Spec §5.6 declares this scope on `POST
   * /orders/{orderId}/authorization/submit`, and §5.7 declares the *same* scope
   * on `POST /cases/{caseId}/submission` and `.../resubmit`. One scope spanning
   * both is deliberate: §2 lists `submission:submit` among the elevated scopes
   * that "always write an audit record identifying the actor, scope used and
   * target" and "cannot be exercised outside an audited path". That control is
   * keyed to this exact string, so splitting it into `preauth:submit` and
   * `claim:submit` left an auditor grepping for the elevated-scope control
   * finding neither — and left any identity provider provisioned per the
   * specification getting a 403 on a route it was granted.
   *
   * `PREAUTH_SUBMIT` is retained and still accepted. Removing it would 403 every
   * currently-provisioned principal on deploy, which is the failure mode this
   * addition exists to fix — it would be perverse to reintroduce it in the act
   * of closing it. The submit routes accept either, so the migration is a
   * provisioning change that can happen on its own schedule rather than a
   * synchronised cutover.
   */
  SUBMISSION_SUBMIT = 'submission:submit',
  /** Human-in-the-loop approval (WP-69). Held by reviewers, never by services. */
  PREAUTH_APPROVE = 'preauth:approve',
  /** Ingesting a payer decision — machine-to-machine integration identity. */
  PREAUTH_DECISION_INGEST = 'preauth:decision:ingest',

  // ---- Agent operation (SOW trust ladder) ----
  AGENT_READ = 'agent:read',
  /** Driving the agent loop. AUTONOMOUS submission additionally needs PREAUTH_SUBMIT. */
  AGENT_RUN = 'agent:run',
  /** Internal Step Functions activity worker identity. */
  AGENT_ACTIVITY = 'agent:activity',

  // ---- Supporting surfaces ----
  RULES_READ = 'rules:read',
  RULES_WRITE = 'rules:write',
  AUDIT_READ = 'audit:read',

  /*
    ---- Adjacent domains ----

    These exist so that `PermissionGuard`'s default-deny (finding C5) is a real
    policy rather than an outage. Inverting the default without a vocabulary for
    the other twenty-one controllers would have denied every non-preauth route
    in the product — a fix that breaks more than the defect it closes.

    Granularity follows the same rule as pre-auth: read, write, and any
    irreversible or outward-facing act are separate authorities. Signing a
    clinical note and writing a draft of one are not the same power.
  */
  CLINICAL_READ = 'clinical:read',
  CLINICAL_WRITE = 'clinical:write',
  /** Physician signature / attestation — the WP-171 case-creating act. */
  CLINICAL_SIGN = 'clinical:sign',

  DOCUMENT_READ = 'document:read',
  DOCUMENT_WRITE = 'document:write',

  CLAIM_READ = 'claim:read',
  CLAIM_WRITE = 'claim:write',
  /** Outward-facing release to DHPO. Distinct from claim:write, as with preauth. */
  CLAIM_SUBMIT = 'claim:submit',

  DENIAL_READ = 'denial:read',
  DENIAL_WRITE = 'denial:write',

  RECONCILIATION_READ = 'reconciliation:read',
  RECONCILIATION_WRITE = 'reconciliation:write',

  ANALYTICS_READ = 'analytics:read',
  INTEGRATION_READ = 'integration:read',
  /** Retrieval over the clinical corpus. Read-only by construction. */
  RAG_QUERY = 'rag:query',
  /** WP-176 — read prior signed consultation notes for continuity of care. */
  NOTES_READ = 'notes:read',

  /*
    ---- Legacy permission strings ----

    `@RequirePermission()` call sites in eligibility, accounts, patients and
    visits emit these literals. They are enumerated here for one specific
    reason: `toScopeSet()` drops unrecognised tokens so a renamed scope fails
    closed, which meant every legacy site was unsatisfiable — the guard checked
    them against a set that could never contain them. Naming them here makes the
    migration honest instead of silently denying.
  */
  ELIGIBILITY_READ = 'eligibility:read',
  ELIGIBILITY_RUN = 'eligibility:run',
  /** Overriding an eligibility block. Audited, reviewer-only. */
  ELIGIBILITY_BYPASS = 'eligibility:bypass',
  VIEW_PATIENT = 'VIEW_PATIENT',
  VIEW_USERS = 'VIEW_USERS',
  MANAGE_USERS = 'MANAGE_USERS',
}

/**
 * Coarse role → scope projection, used when an identity provider issues roles
 * rather than granular scopes. Least privilege: a clinician cannot submit, and
 * a service account cannot approve.
 *
 * Composed from named bundles rather than written out per role. Core CS: one
 * definition per capability, so widening `CLINICAL_DESK` cannot widen a role
 * the author forgot to look at, and no role can drift out of step with another.
 */
const READ_ONLY_DESK: readonly Scope[] = [
  Scope.PREAUTH_READ,
  Scope.AGENT_READ,
  Scope.RULES_READ,
  Scope.CLINICAL_READ,
  Scope.DOCUMENT_READ,
  Scope.CLAIM_READ,
  Scope.DENIAL_READ,
  Scope.RECONCILIATION_READ,
  Scope.ANALYTICS_READ,
  Scope.INTEGRATION_READ,
  Scope.RAG_QUERY,
  Scope.ELIGIBILITY_READ,
  Scope.VIEW_PATIENT,
  Scope.NOTES_READ,
];

/** Everything a coordinator needs to move work forward, minus approval. */
const COORDINATOR_DESK: readonly Scope[] = [
  ...READ_ONLY_DESK,
  Scope.PREAUTH_WRITE,
  Scope.PREAUTH_RUN,
  Scope.PREAUTH_SUBMIT,
  // The specification's name for the same authority (API Spec §5.6 / §5.7).
  // Granted alongside, so a coordinator satisfies either spelling and the
  // rename needs no synchronised provisioning cutover.
  Scope.SUBMISSION_SUBMIT,
  Scope.AGENT_RUN,
  Scope.CLINICAL_WRITE,
  Scope.DOCUMENT_WRITE,
  Scope.CLAIM_WRITE,
  Scope.CLAIM_SUBMIT,
  Scope.DENIAL_WRITE,
  Scope.RECONCILIATION_WRITE,
  Scope.ELIGIBILITY_RUN,
];

export const ROLE_SCOPES: Readonly<Record<string, readonly Scope[]>> = Object.freeze({
  /*
    A clinician documents and signs; they do not release packets to payers and
    they do not approve their own agent output. `CLINICAL_SIGN` is theirs alone
    — WP-171 makes physician signature the case-creating act, so it cannot be
    delegated to a coordinator or a service account.
  */
  clinician: [
    ...READ_ONLY_DESK,
    Scope.PREAUTH_WRITE,
    Scope.CLINICAL_WRITE,
    Scope.CLINICAL_SIGN,
    Scope.DOCUMENT_WRITE,
    Scope.ELIGIBILITY_RUN,
  ],
  coordinator: COORDINATOR_DESK,
  reviewer: [
    ...COORDINATOR_DESK,
    Scope.PREAUTH_APPROVE,
    Scope.AUDIT_READ,
    Scope.ELIGIBILITY_BYPASS,
  ],
  admin: Object.values(Scope),
  /*
    Machine identity: ingests payer responses and runs Step Functions
    activities. Deliberately holds no approval, no signature, and no write to
    clinical content — a compromised integration credential must not be able to
    manufacture the human consent that WP-69 requires.
  */
  integration: [
    Scope.PREAUTH_READ,
    Scope.PREAUTH_DECISION_INGEST,
    Scope.AGENT_ACTIVITY,
    Scope.CLAIM_READ,
    Scope.INTEGRATION_READ,
  ],
});

const ALL_SCOPES = new Set<string>(Object.values(Scope));

export function isKnownScope(value: string): value is Scope {
  return ALL_SCOPES.has(value);
}

/**
 * Normalise whatever the IdP issued into a scope set.
 *
 * Accepts the three shapes Cognito actually emits — space-delimited `scope`,
 * an array `scp`, and `cognito:groups` — plus locally-issued permission lists.
 * Unknown strings are dropped rather than carried, so a renamed upstream scope
 * fails closed (denied) instead of matching by accident.
 */
export function toScopeSet(input: {
  scope?: unknown;
  scp?: unknown;
  groups?: unknown;
  permissions?: unknown;
  roles?: unknown;
}): ReadonlySet<Scope> {
  const out = new Set<Scope>();

  const absorb = (raw: unknown): void => {
    if (typeof raw === 'string') {
      for (const part of raw.split(/[\s,]+/)) {
        const token = part.trim();
        if (!token) continue;
        // Cognito resource-server scopes arrive as `resource/scope`.
        const bare = token.includes('/') ? token.slice(token.indexOf('/') + 1) : token;
        if (isKnownScope(bare)) out.add(bare);
        else absorbRole(bare);
      }
      return;
    }
    if (Array.isArray(raw)) {
      for (const item of raw) absorb(item);
    }
  };

  const absorbRole = (name: string): void => {
    const granted = ROLE_SCOPES[name.toLowerCase()];
    if (granted) for (const s of granted) out.add(s);
  };

  absorb(input.scope);
  absorb(input.scp);
  absorb(input.permissions);
  absorb(input.groups);
  absorb(input.roles);
  return out;
}
