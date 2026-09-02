# Eligibility engine (Node.js + TypeScript)

Deterministic eligibility decision logic used by the Nest `eligibility` module.

## Layout

| Path | Role |
|------|------|
| `services/eligibility/` | Pure decision engine + parity tests |
| `backend/src/modules/eligibility/` | HTTP surface, persistence, QA seeds |

## Local check

```bash
cd backend/services/eligibility && npm test
```
