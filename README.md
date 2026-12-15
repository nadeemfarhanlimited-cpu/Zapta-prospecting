# Zapta Prospector

AI-assisted B2B prospecting and data-extraction platform for Zapta Technologies.
You describe an ICP in plain English. Claude turns it into structured filters you can edit. A durable pipeline then finds companies and decision makers through Apollo, enriches, normalizes, deduplicates, verifies and qualifies them. It stores everything in a central Postgres database, exports your exact 23-column CSV, and pushes approved contacts to Smartlead.

**Stack:** Next.js 15 (App Router, TypeScript, Tailwind) on Vercel · Supabase Postgres + Supabase Auth · Claude API · Postgres-backed durable job queue (Vercel Cron, GitHub Actions or a standalone worker) · Vitest.

---

## What works, and what has been verified

| Area | Status | How it was verified |
|---|---|---|
| Database schema (21 tables, indexes, uniqueness rules, RLS, first-user-is-admin trigger) | ✅ | Applied twice (idempotent) to real PostgreSQL 16 |
| 12-stage pipeline with checkpoints, resume, pause/resume/cancel/retry, leases, backoff | ✅ | End-to-end test on real Postgres. Provider HTTP is stubbed with doc-shaped responses; the job is forced through ~100 resumable ticks |
| Strict 4-state qualification (required / preferred / excluded / **unknown → review**) | ✅ | Unit tests. Unknown headcount goes to review and never passes silently |
| Dedupe & merge (email → LinkedIn → Apollo id → name+domain), field provenance, source ranking, campaign history preserved | ✅ | Integration test against pre-existing imported data |
| 23-column CSV exporter (exact headers/order/spelling, BOM, CRLF, quoting, formula-injection guard, de-dupe) | ✅ | Byte-level unit test, plus a round trip of your **29,879-row sample file**: headers are identical and each email appears once |
| CSV import (Growme exports / historical lists in the template format) | ✅ | Full sample imported through the real API: 29,879 rows in ~90–110 s, 0 errors, 243 exact duplicates merged, 85 sent to duplicate review |
| Email-verification cache (no repeat credit spend) | ✅ | Integration test |
| Secrets: AES-256-GCM at rest, never returned to the browser, redacted from errors | ✅ | Manual API check |
| All 12 UI sections render with no console errors | ✅ | Headless Chrome against the dev server |
| Production build | ✅ | `next build` |
| **Live Apollo / Claude / MillionVerifier / Smartlead calls** | ⚠️ **Not yet exercised** | The build sandbox has no API keys and cannot reach these hosts. Each connector follows the official docs and has a **Test connection** button. Run it after deploy |
| Growme Organic API | ⛔ Requires configuration | No public API documentation exists, so no endpoints were invented. CSV import of Growme exports is the supported workflow |
| Sales Navigator | ⛔ Disabled by design | Waits for an authorized LinkedIn integration. No scraping, cookies or browser automation |
| 80–100k records/day | ⚠️ **Not load-tested** | See "Capacity" below |

Run the tests: `npm test`. This needs a local Postgres on socket `/tmp/pg`, port 5433, with `/tmp/pg/auth_stub.sql`. See `tests/pipeline.int.test.ts`.

---

## Deploy (about 20 minutes)

1. **Supabase**: create a project.
   - SQL Editor → run `supabase/migrations/0001_init.sql`.
   - Auth → Providers → Email: enabled. Optionally turn off "Confirm email" for internal use.
2. **GitHub**: push this folder to a new private repo.
3. **Vercel**: import the repo and set these environment variables (see `.env.example`):
   - `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`
   - `DATABASE_URL`: the Supabase **transaction pooler** connection string (port 6543)
   - `APP_ENCRYPTION_KEY`: 32+ random characters. **Never change it after saving keys.**
   - `CRON_SECRET`: a random string
4. Deploy. Open the URL and **create the first account; it becomes admin**.
5. **Source Integrations**: paste the keys for Claude, Apollo (**master key**, required for People API Search), MillionVerifier and Smartlead. Press **Test connection** on each.
6. **Background worker**. Pick one:
   - Vercel **Pro**: `vercel.json` already schedules `/api/worker/tick` every minute.
   - Vercel Hobby: enable `.github/workflows/worker-tick.yml` (every 5 min; add repo secrets `APP_URL`, `CRON_SECRET`), or
   - High volume: run `npm run worker` on any always-on host (Railway, Fly, Render, a VM) with `DATABASE_URL` + `APP_ENCRYPTION_KEY`. You can run several workers safely.

   Jobs also start right away when launched, and a **Process now** button exists in the Processing Center.

---

## Using it

1. **ICP Studio**: type the ICP and press *Interpret with Claude*. Edit any filter. For plain-English changes, use *Preview changes*: you see a diff and choose Apply or Discard. Save the profile (it is versioned with a change history).
2. **Search Builder**: set the limits (companies, contacts per company, **Apollo credit cap**) and an optional export *Tier* label. You also see the exact Apollo request. Then start the job.
3. **Processing Center**: live per-stage processed / passed / rejected / errors with reasons, plus logs. You can pause, resume, cancel or retry.
4. **Data Quality Center**: approve or reject companies whose required facts were *unknown*, then press *Retry* on the job to search their people. Resolve possible duplicates and manage the suppression/DNC list.
5. **Contacts**: approve, reject or re-verify.
6. **Export Center**: filter, preview the 23 columns, download.
7. **Smartlead Handoff**: pick a campaign and send approved, verified contacts.

**Central Database → Import CSV**: load your historical lists first (e.g. the "Verified … Unused" files). New jobs then deduplicate against everything you already own, and they reuse existing contacts without spending Apollo credits.

---

## Extraction Center: downloads, coverage and enrichment

- **Download CSV** offers: all extracted records, verified emails only (Valid), valid + catch-all, records with an email, records with a personal phone, and complete records. Every run file has the 23 standard columns plus **Email Status** and **Verified At**.
- **Complete** = first + last name, title, a usable email (not invalid / throwaway), company and website. A phone is no longer required.
- **Data coverage** shows how many of the run's records have each field (email, verified email, personal / company phone, website, LinkedIn, location, industry, headcount…).
- **Enrich this run**: pick Prospeo, ContactOut, Snov.io and/or Apollo in the order to try them, choose emails and/or phones, optionally verify what is found and cap the number of lookups. Each provider only gets the records still missing data, and a provider is never asked twice about the same person. Phones come from Prospeo (10 credits each) and ContactOut; Snov.io and Apollo find emails only. Add their keys in **Source Integrations** (Snov.io as `client_id:client_secret`). No database migration is needed.

## CSV mapping (decisions to confirm)

Headers are fixed to your sample file. How each column is filled:

| Column | Source | Note |
|---|---|---|
| First Name / Last Name / Title / Email | person | |
| jobLevel | Apollo `seniority` mapped to your vocabulary ("Chief X Officer (CxO)", "Director", …), or the imported file's value | **Not guessed from the title** |
| Website | company bare domain (`lennar.com`) | |
| Company | company name | |
| **Contact** | **person's own phone** from the provider | ❓ Please confirm. In your sample this column holds phone numbers. The same numbers repeat across hundreds of unrelated companies (e.g. one number across 461 companies), so the provider may be returning shared or placeholder numbers |
| **Company Contact** | **company main phone** (Apollo `primary_phone`) | ❓ Please confirm. Blank in all 29,879 sample rows |
| lInked in | person LinkedIn URL, canonical form | |
| Location | person "City, State, Country" | |
| Industry | company industry | Historical list labels such as `Real Estate_Owner Level_50-200 EMP…` are not treated as industries |
| Real Estate Subindustry | the file's value, or a rule-based classification from company evidence; blank if nothing matches | |
| summary / headline / department | person (Apollo has no summary, so it stays blank) | |
| companyDescription | company description | Historical rows holding 1–3 word department labels here are ignored |
| Country | "USA", "Canada", … | |
| Tier | Export-level label set per job or export; otherwise the imported value | ❓ Confirm the meaning (your sample only has "Owner Level") |
| Emp_Head-Count | employee bucket such as `11-50-Emp` | ❓ Confirm buckets. Sample mixes `11-50-Emp`, `Tier 1`, `1-10-Teir-1` |
| Status | `Unused` → `Used` once sent to Smartlead | |
| Data source | `Apollo`, `Growme Organic`, `Import`, or the original label from an imported file | |
| State | person's state (full name) | |

Unknown values are always left **blank**, never "NA" or "No data found".

---

## Architecture notes

- **Pipeline** (`src/lib/pipeline/worker.ts`): each stage handler processes one bounded batch, then saves a checkpoint (`job_steps.cursor` plus per-record state in `job_people`). Jobs are claimed with `FOR UPDATE SKIP LOCKED` and renewed through a heartbeat lease. Transient provider errors back off exponentially (up to 5 attempts). Fatal errors (bad key, not configured) fail fast with a clear message. All writes are idempotent upserts, so re-running a batch never duplicates.
- **Rate limits**: one-minute windows are shared in Postgres (`rate_windows`), so parallel workers can't exceed provider limits. Requests per minute are configurable per provider.
- **Credits**: per-provider daily calls, credits and errors are tracked in `api_usage`. Each job has an Apollo enrichment credit cap. People already stored with an email are reused, at 0 credits.
- **Qualification** (`src/lib/qualify.ts`): required title *or* seniority qualifies a person. Apollo ANDs those two filters, so the search runs them as two passes. Preferred criteria only affect ranking and are never sent to Apollo as filters.
- **Merge policy** (`src/lib/store.ts`): source rank is manual 100 > Apollo 80 > Growme 60 > import 50. Empty values never overwrite. An existing email is never replaced; a conflicting email becomes a duplicate review instead.

## Capacity

The target is millions of stored records and 80–100k processed records a day. The design supports it: batched set-based SQL, indexes on every dedupe key, horizontally scalable workers and shared rate limiting. **It has not been load-tested.** Measured so far: CSV import ran at ~300 rows/s through one dev-server instance. In practice, Apollo plan limits will cap daily volume. People enrichment is 10 people per call, and People API Search is documented at 600 calls/hour. Load-test against your real plan before relying on the target.
