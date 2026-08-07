# Ambient Listening — Foundation Backend (Django)

Foundation stage only: encounter + audio + transcript + clinical fact + coding
data pipeline, with **mock AI responses**. No real Whisper/Jais/SapBERT/RAG
connected yet — that's the next phase, once this foundation is reviewed.

## Setup

Part of the main Medexa Django project — run from repo root (`manage.py` +
`config/settings.py`), not a nested ambient project:

```bash
pip install -r requirements.txt
python manage.py migrate
python manage.py runserver
```

Uses the project database (SQLite locally by default).

## Apps

| App | Responsibility |
|---|---|
| `encounters` | Encounter model + basic CRUD/status APIs |
| `audio` | AudioSession, AudioSegment + upload APIs |
| `transcripts` | TranscriptSegment + mock transcription |
| `clinical_facts` | ClinicalFact + mock fact extraction |
| `coding` | ProposedCode, AttestedCode + mock code proposal, approve/reject |
| `audit` | AuditLog — every action above is logged here |

## Architecture rule followed throughout

**Views never contain business logic.** Every view is a thin translation
layer: parse request -> call the app's `*_service.py` function -> serialize
response. All actual logic (creating records, state transitions, audit
logging) lives in the service files:

- `encounters/encounter_service.py`
- `audio/audio_service.py`
- `transcripts/transcript_service.py`
- `clinical_facts/clinical_fact_service.py`
- `coding/coding_service.py`
- `audit/audit_service.py`

## Where the mocks are (and what replaces them later)

| File | Function | Mock now | Real thing later |
|---|---|---|---|
| `transcripts/transcript_service.py` | `transcribe_audio_segment()` | Returns a canned transcript | Self-hosted Whisper call |
| `clinical_facts/clinical_fact_service.py` | `extract_facts_from_transcript()` | Returns a canned fact | scispaCy/medspaCy (English) or Jais (Arabic/mixed) |
| `coding/coding_service.py` | `propose_codes_for_fact()` | Returns fixed candidate codes | SapBERT + pgvector retrieval, Jais re-ranking |

Each of these is a single function — the AI layer connects by rewriting the
body of that one function per file, nothing else in the app needs to change.

## API endpoints (all under `/api/`)

```
POST   /encounters/
GET    /encounters/
GET    /encounters/<id>/
PATCH  /encounters/<id>/status/

POST   /audio-sessions/
PATCH  /audio-sessions/<id>/status/
POST   /audio-sessions/<id>/segments/
GET    /audio-sessions/<id>/segments/

POST   /audio-segments/<id>/transcribe/        (mock)
POST   /transcript-segments/                    (manual save)
GET    /transcript-segments/?encounter_id=

POST   /transcript-segments/<id>/extract-facts/ (mock)
POST   /clinical-facts/                         (manual save)
GET    /clinical-facts/?encounter_id=

POST   /clinical-facts/<id>/propose-codes/      (mock)
GET    /proposed-codes/?encounter_id=
POST   /proposed-codes/<id>/approve/
POST   /proposed-codes/<id>/reject/
GET    /attested-codes/?encounter_id=

GET    /audit-logs/?encounter_id=
```

## Verified milestone flow (tested end-to-end)

create encounter -> start audio session -> upload audio segment -> mock
transcribe -> mock extract facts -> mock propose codes -> approve one code
-> attested code created -> every step visible in the audit log.

## Updates since initial build

- **Audio segment upload now handles real files.** `POST
  /audio-sessions/<id>/segments/` takes `multipart/form-data` with an
  `audio_file` field, saves it to local disk (`MEDIA_ROOT`), and computes
  the checksum server-side. Swapping to Azure Blob Storage later is a
  `settings.py`/`STORAGES` change only (via `django-storages`'s Azure
  backend) — `audio_service.py` and the view don't need to change.
- **Sequence numbers are now server-assigned**, not client-supplied —
  guarantees 0, 1, 2, ... with no gaps or duplicates regardless of upload
  timing. Uses `select_for_update()` to avoid a race condition if two
  segments for the same session upload at nearly the same instant.
- **AudioSession resume already worked**, just wasn't demonstrated
  initially: `PATCH /audio-sessions/<id>/status/` with `{"status":
  "recording"}` resumes a `paused` session — no separate "resume" endpoint
  needed, it's the same status update.
- **ClinicalFact.transcript_segments is now many-to-many**, not a single
  FK — a fact can be grounded in more than one transcript segment (e.g.
  negation context split across two sentences). This also matters for the
  audit/hallucination-check requirement: every fact needs to be traceable
  to the segment(s) it actually came from.

## Known open items (flagged, not blocking)

- Local disk storage is a stand-in for Azure Blob Storage — functionally
  equivalent for foundation-stage testing, not the production storage
  target.
- Speaker diarization (`speaker_label`) is present in the schema but stays
  `unknown` until diarization is connected.
- Session-per-resume vs. one session with internal pause/resume events is
  still a judgment call — resume works either way, this is about how many
  `AudioSession` rows a single recording produces if paused/resumed
  multiple times.
