# Pre-authorization agent (WP-62 / WP-69 / WP-173, SOW §5.6)

Deterministic prior-authorization assessment, human-in-the-loop review, payer
submission and decision ingest, plus the shadow→assist→autonomous learning loop.

## Persistence: this module is Prisma-only

Pre-auth uses **Prisma exclusively**. There is no TypeORM entity, repository or
`DataSource` injection anywhere under `src/modules/preauth/` or
`src/modules/rules/`, and there should not be.

That is worth stating explicitly because the repository as a whole runs **two**
ORMs. TypeORM is still live in four other work packages and in the shared
`src/infrastructure/database/` DataSource:

| Owner area                    | TypeORM files |
| ----------------------------- | ------------: |
| `src/modules/eligibility`     |            14 |
| `src/modules/encounters`      |            11 |
| `src/infrastructure/database` |             9 |
| `src/modules/accounts`        |             8 |
| `src/modules/audit`           |             3 |

**Removing TypeORM is not a pre-auth task.** Every one of those files belongs to
another work package, with its own tests and its own owner. A pre-auth sprint
that rewrote them would be changing other teams' code and other teams' schema
assumptions on their behalf — so the dual-ORM situation is documented here and
deliberately left alone rather than half-migrated.

The practical consequence for anyone working in this module: there is no
dual-ORM hazard *inside* pre-auth to work around. Read and write through
`PrismaService`. Two rules follow from how tenancy is enforced:

- **`prisma.db`, never `prisma.raw`.** `db` fails closed when no tenant is bound
  in the AsyncLocalStorage store; `raw` does not, and a query that escapes the
  tenant scope escapes row-level security with it.
- **Schema changes go in `prisma/migrations/`, applied with
  `prisma migrate deploy`.** Never `prisma db push` — RLS policies exist only in
  migration SQL, and `push` silently skips them, producing a database that looks
  correct and enforces nothing.

## API conformance

Divergences from API Spec §5.6 / Chapter 3 and the LLD §3.5 vocabulary are
tracked in [CONFORMANCE.md](CONFORMANCE.md) — what was closed, what remains
deliberately different and why, and every file changed outside this module.

Two rules follow from that work:

- **The status axes are the LLD §3.5 registry, verbatim.** `Accepted` and
  `Changed` are different reviewer outcomes; a payer decision never writes
  `reviewStatus`. Collapsing either destroys the divergence signal WP-112 learns
  from.
- **`.../authorization/response` is the payer's answer, not our draft.** The
  WP-68 draft is at `.../response/draft`. They are different documents that share
  a FHIR resource type.

## Verification

```bash
npx tsc --noEmit
npx jest --runInBand src/modules/preauth src/modules/rules
npx jest --runInBand src/infrastructure/prisma
```

The third command is the tenant-isolation suite. It needs a container runtime
(Testcontainers starts its own Postgres and applies the real migrations). Without
one it **skips rather than passes** — a tenant-isolation test that always skips
would report success while proving nothing, so the skip is loud and the CI
workflow in `.github/workflows/preauth.yml` is where the guarantee is actually
established.
