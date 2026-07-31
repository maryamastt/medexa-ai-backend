# Shared free Postgres setup (Medexa) — Supabase

Goal: one cloud database everyone uses. Code stays on each laptop; data lives in Supabase.

**Host choice: [Supabase](https://supabase.com)** (free tier Postgres).

---

## Part A — You (owner) create the shared DB

### Step 1 — Sign up and create a project

1. Go to https://supabase.com  
2. Sign up (GitHub login is fine)  
3. **New project**  
   - Name: e.g. `medexa-shared`  
   - Set a strong **database password** (save it — you need it for the URI)  
   - Pick a region close to the team  
4. Wait until the project is ready (green / active)

### Step 2 — Get the Postgres connection string

Supabase moved this out of a simple “Connection string” block. Use **Connect**:

1. Open your project in the dashboard  
2. At the **top** of the project page, click the green **Connect** button  
   (or open: `https://supabase.com/dashboard/project/<your-project-ref>?showConnect=true`)  
3. In the panel, open the **Connection string** / **ORM** / **URI** tab  
4. Choose type:
   - **Session pooler** (port **5432**) — best default on free tier (works on IPv4 networks)  
   - **Direct** — only if your network supports IPv6 (or you paid for IPv4 add-on)  
   - Avoid **Transaction** pooler (6543) for Django `migrate` unless you know you need it  
5. Copy the URI. It looks like:

```text
postgresql://postgres.XXXXXXXX:[YOUR-PASSWORD]@aws-0-REGION.pooler.supabase.com:5432/postgres
```

6. Replace `[YOUR-PASSWORD]` with the database password you set at project creation  

If you still don’t see a full URI, build it from **Project Settings → Database → Connection info** (Host, Port, User, Database):

```text
postgresql://USER:PASSWORD@HOST:PORT/postgres?sslmode=require
```

For pooler usernames, Supabase often uses `postgres.<project-ref>` (not just `postgres`) — copy exactly what Connect shows.


### Step 3 — Put it in your local `.env`

1. Open `c:\medexa-main\medexa-main\.env`  
2. Set (one line):

```env
DATABASE_URL=postgresql://postgres:YOUR_PASSWORD@db.PROJECT-REF.supabase.co:5432/postgres?sslmode=require
```

3. Comment out any old localhost / SQLite `DATABASE_URL`  
4. Save

Special characters in the password (e.g. `@`, `#`, `%`) must be **URL-encoded** in the URI.

### Step 4 — Confirm Django talks to Supabase

```powershell
cd c:\medexa-main\medexa-main
# Ctrl+C if runserver is running

.\.venv\Scripts\python.exe -c "import os; os.environ.setdefault('DJANGO_SETTINGS_MODULE','config.settings'); import django; django.setup(); from django.db import connection; print(connection.vendor); print(connection.settings_dict.get('HOST'))"
```

You should see:

- `postgresql`  
- a host containing `supabase` / `pooler.supabase.com` — **not** `localhost`

### Step 5 — Create all tables on Supabase

```powershell
.\.venv\Scripts\python.exe manage.py migrate
```

Tables appear under Supabase: **Table Editor** (and in **SQL** → schemas).

### Step 6 — (Optional) Copy your current local data up

Only if you want existing local rows on Supabase.

**A. Dump local**

```powershell
& "C:\Program Files\PostgreSQL\18\bin\pg_dump.exe" -U medexa -h localhost -d medexa -F c -f c:\medexa-main\medexa_local.dump
```

**B. Restore to Supabase**

Use `pg_restore` with Supabase host/user/`postgres` DB, or Supabase SQL import tools.  
If this is painful, skip: migrate empty, then recreate demo data in Django admin / Table Editor.

### Step 7 — Django admin user on the shared DB

```powershell
.\.venv\Scripts\python.exe manage.py createsuperuser
```

### Step 8 — Smoke-test

```powershell
.\.venv\Scripts\python.exe manage.py runserver
```

Create a patient/claim in admin. Confirm the row in Supabase **Table Editor**.

### Step 9 — Share access (privately)

Send teammates via 1Password / private chat:

- full `DATABASE_URL` (with password)  
- “paste into `.env`, never commit”

Do **not** put this in GitHub.

You can also invite them in Supabase (**Project Settings → Team**) so they can use the dashboard; they still need the URI for Django.

---

## Part B — Each teammate

### Step 1 — Clone and set up

```powershell
git clone <repo-url>
cd medexa-main
python -m venv .venv
.\.venv\Scripts\activate
pip install -r requirements.txt
```

### Step 2 — Create `.env`

Paste the **same** `DATABASE_URL`:

```env
DATABASE_URL=postgresql://postgres:YOUR_PASSWORD@db.PROJECT-REF.supabase.co:5432/postgres?sslmode=require
```

### Step 3 — Confirm host

Same one-liner as Part A Step 4 — must show Supabase host.

### Step 4 — Migrate?

- **Usually no** if owner already migrated  
- **Yes** only when the team agrees after new migrations are merged

### Step 5 — Run

```powershell
.\.venv\Scripts\python.exe manage.py runserver
```

Same data as everyone else.

---

## Part C — How the team works day to day (simple)

You all share **one** Supabase database. Think of it like one Google Sheet: anyone can change it, so be careful.

### 1. Code goes to GitHub — secrets do not
- Push your Python/Django changes as usual.
- **Never** put `.env` or the database password in GitHub.

### 2. Who runs `migrate`?
`migrate` changes the **table structure** for everyone at once.

- **Normal day:** just code and test. Don’t run migrate.
- **After someone merges a PR that adds migrations:** **one** person (agree who) runs:
  ```powershell
  .\.venv\Scripts\python.exe manage.py migrate
  ```
- Don’t have three people run migrate at the same time.

### 3. Testing on the shared DB
- Creating patients/claims in admin is fine — the whole team will see them.
- Don’t delete everything or run commands that wipe the DB (`flush`, drop project, etc.) without telling the team.

### 4. If you might break the database
Use your **old local** Postgres for experiments:
1. Temporarily point `.env` back at `localhost`
2. Experiment
3. Switch `.env` back to Supabase when done  

Leave Supabase as the stable shared copy.

### 5. Password
Only share the `DATABASE_URL` in a private place (1Password / DM). Not in a public Slack/Discord channel forever.

---

## Part D — Checklist

- [ ] Supabase project created; DB password saved  
- [ ] `.env` has Supabase URI + `sslmode=require`  
- [ ] `connection.vendor` = `postgresql`; HOST is Supabase  
- [ ] `migrate` succeeded once  
- [ ] Admin works; rows visible in Table Editor  
- [ ] Teammates use the same URI  
- [ ] URI not in GitHub  

---

## If something fails

| Symptom | Fix |
|---------|-----|
| Still localhost / SQLite | Wrong or missing `DATABASE_URL` in `.env`; restart terminal |
| Password / auth failed | Re-copy URI; URL-encode special chars in password |
| SSL error | Add `?sslmode=require` |
| Connection timeout | Check VPN/firewall; try **direct** host `db.xxx.supabase.co:5432` |
| “relation does not exist” | Run `migrate` against Supabase |
| Teammate empty DB | Different URI or still on localhost |
| Pooler oddities with Django | Prefer **direct** connection (port 5432) for local `runserver` |

---

## Pooler vs direct (short note)

- **Direct** (`db.<ref>.supabase.co:5432`) — best for local Django `runserver` / `migrate`  
- **Pooler** — better for many serverless connections; can confuse long-lived Django if misconfigured  

Start with **direct + sslmode=require**.

---

## Summary

**Create Supabase project → copy Database URI → put in `.env` → migrate once → share URI privately → team all use the same DB.**

Git shares code and migrations. Supabase holds the shared data.
