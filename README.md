# Koya Talent operations bulletin (Koya Academy, Week 2)

An n8n automation that pulls Sales (Google Sheets), Project Delivery (Airtable) and People Ops (API) data, calculates the KPIs in code for a chosen period, has Claude explain them, checks every number Claude quotes, stores it all in Supabase and shows it on a signed-in dashboard.

- **Dashboard:** https://koya-ops-bulletin.vercel.app (demo login in the submission, not in this repo)
- **Reference date:** 30 June 2026. Periods are last 30 days, last 90 days, year to date and custom.

## What is where

| Folder | What it holds |
|---|---|
| `workflows/` | **The two n8n workflows to import:** `ops-reporting.clean.json` (main) and `error-alerts.clean.json` (crash alerts). Personal IDs are `PASTE_..._HERE` placeholders. |
| `engine/` | The reporting engine (cleaning, period filters, metrics, data warnings) and the Claude prompt and number checker. The same code runs inside the **Build Reports** and **Check Insights** nodes. |
| `n8n/` | The scripts that generate the workflow files from the engine, so the code in n8n and here never drift apart. Also the model-comparison workflow (`n8n/model-trial/`) and the node code for pasting (`n8n/paste/`). |
| `supabase/` | Tables, row-level security, login allowlist, run lock and the save function. |
| `dashboard/` | The React dashboard (Vite, deployed on Vercel). The browser only holds the public Supabase key and can read nothing until signed in. |
| `test/`, `test-data/` | The local simulator for each failure scenario, the checker tests and a copy of the source data. |
| `NOTES.md` | Every design decision, live test and bug found, in order. |

## Setup in short

1. Run `supabase/schema.sql`, then `supabase/functions.sql`, in a new Supabase project. Create one user under **Authentication**, add their email to `dashboard_viewers`, and turn sign-ups off.
2. Import the two workflows into n8n, replace the `PASTE_..._HERE` values in **Settings**, and pick credentials (Supabase secret key, Airtable read-only token, Google Sheets, Anthropic, Gmail). Set *Koya Ops Reporting – Crash Alerts* as the error workflow.
3. In `dashboard/`, set `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY` and `VITE_N8N_WEBHOOK_URL`, then `npm install && npm run build`.

No keys are stored in this repository. All of them live in n8n's credential manager or in Vercel's environment settings.
