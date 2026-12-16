# Week 2 – AI Operations Reporting System: working notes

Reference date: **30 June 2026** (all periods anchored here, never "today").

## Sources

| Source | Where | Records |
|---|---|---|
| Sales | Google Sheet `153Cvbp…YuYH4s`, Sheet1 | 148 |
| Project Delivery | Airtable (own copy) base (ID in n8n/ids.local.json, not in the repo) | 74 |
| People Ops | `GET https://week2-people-ops-api.vercel.app/api/people-ops` | 92 |

## Data traps found (before building)

1. **Sales spend is repeated.** `marketing_spend` is the monthly figure copied onto every row of that month. Summing rows makes spend 8× too high.
2. **"Active" people who haven't started.** Some have start dates in July and August 2026, after the reference date.
3. **The API date filter matches any date field** (for example an exit date), not the application date. Fetch everything and filter in code.
4. **Projects only store their current status.** There's no history, so "blocked during the period" can't be known exactly.
5. **Every open project is overdue** on 30 June (41–526 days).
6. **Planted bad rows:** LEAD-MISS-STATUS, LEAD-MISS-AMOUNT, LEAD-BAD-DATE (2026-02-30), LEAD-MISS-SOURCE, EMP-BAD-STATUS, EMP-MISS-OFFER (legitimately blank, since they're a candidate), PROJ-MISS-DUE, PROJ-MISS-COST.

## Agreed rules (assumptions for the reflection)

1. **Sales:** every metric filters on `date`. Marketing spend counts once per month and is pro-rated by days for partial months.
2. **Projects:**
   - Active = kicked off on or before the period end AND (not completed OR completed on or after the period start).
   - Completed = `completed_date` falls in the period.
   - Blocked = status is Blocked now AND kicked off on or before the period end, labelled "currently blocked".
3. **People:** headcount on a date = started on or before it AND (no exit, or exit after it). The status field is never used for headcount.
4. **Trends:** also calculate the previous period of the same length, so Claude compares real numbers.
5. **Comparison periods:** last 30 days is compared with the 31 days before it. Last 90 days is compared with the previous three calendar months. Year to date is compared with the same dates last year.
6. **Attrition:** exits divided by headcount at the end of the day before the period starts. Headcount on the last day of the period counts people who have started and haven't left.
7. **Bad rows are kept.** A bad row is left out only of the calculation it breaks, and is logged as a data quality warning.

## Design decisions

- **Periods:** each scheduled or manual run precomputes last 30 days, last 90 days and year to date. A custom range is calculated on demand through a webhook. Clicking around the dashboard never triggers a Claude call.
- **Triggers:** a daily schedule (fresh dashboard, plus a staleness warning if runs stop), a dashboard "Refresh now" button and custom range (both through a webhook), and a manual trigger for testing. With static data the schedule rarely changes anything. It's kept for production realism, and the metrics fingerprint means unchanged runs make no Claude call.
- **Re-runs:** records are upserted on their source ID (no duplicates). Reports keep their history and the dashboard shows the latest successful one. A failed source never overwrites good data.
- **Claude step:** Claude gets a compact summary of one period: metrics, previous-period metrics, changes already calculated in code, breakdowns, the data quality summary and data caveats. It returns JSON with executive_summary, risks (each citing a metric), actions, data_quality_warnings and department_notes. Code checks that every cited metric exists and matches; a mismatch is marked "unverified". If Claude fails, the metrics still save, the insights show as "unavailable", and an alert goes out.
- **Model:** Claude Sonnet 5.5 at low effort to start. Run Haiku 5.5 (and medium effort) once on the same input to compare. Prices checked 14 Dec 2026: Haiku 5.5 $0.10/$0.50, Sonnet 5.5 $2/$10, Opus 5.5 $4/$20 per million tokens (in/out).
- **Failure handling:**
  - A source that's down gets 3 retries, then the run carries on with the other sources and uses the last good copy from Supabase, labelled with its date.
  - An empty response or changed columns is treated as "source down", never as zero.
  - If Claude fails, the metrics still show and the insights show as "unavailable".
  - A run counts as successful only after every write.
  - An Error Trigger workflow emails if the whole run crashes.
  - The "Last updated" label turns amber after 36 hours.
  - Alerts are throttled through `alert_log`.
  - Custom ranges are validated, cached by fingerprint and limited to 20 an hour.
- **n8n Claude node:** model set By ID, adaptive thinking, effort choices Low/Medium/High. Raise Maximum Number of Tokens from 4096 to 8000, because thinking counts towards the limit and would otherwise cut the JSON short.
- **Supabase:** schema in `supabase/schema.sql`. The browser (publishable/anon key) can only read reports, insights, quality notes and runs. Raw records, including employee rows, are never readable from the browser.
- **Dashboard:** a small React app on Vercel that reads Supabase with the read-only anon key (RLS: read only). Its design is directed and reviewed with the Impeccable skill so it doesn't look generic.

## Reflection material

- **Why keep the daily schedule:** "With static test data the schedule rarely changes anything, and the fingerprint means those runs make no Claude call. I kept it because in production the sources change daily, and a regular run lets the dashboard show when the data has gone stale."
- **Metric check (test 3):** the engine (`engine/reporting-engine.js`) and a separate Python calculation written independently give identical results for all three periods (14 Dec 2026). YTD: 49 leads, revenue 189,450, win rate 60%, spend 14,100, on-time 55%, variance +3,060, headcount 54 → 81, 3 exits.
- **Data observation:** win rate is a flat 60% in every period. The test data is regular, so a good Claude answer should say "stable", not invent a trend.
- **Two database functions instead of many writes:** `get_run_context` (one read at the start) and `save_run` (one all-or-nothing save at the end), in `supabase/functions.sql`. Only the server key can run them. Tested on 14 Dec with real record shapes inside a transaction that was undone afterwards.
- **Claude checker test:** an honest answer passes. An answer with an invented revenue (250,000), an invented "35%" and a wrong cited value (48 vs 55) is marked `unverified`. A Claude error becomes `unavailable`. The prompt is about 1,800 tokens.
- **Simulated n8n run, 5 scenarios:**
  - Normal: 3 reports.
  - Airtable down: the last good copy is used and kept, and an alert goes out.
  - Nothing changed: 0 Claude calls.
  - Custom range: works.
  - 30 Feb custom date: refused before any work.
- **Found while testing:** the year-to-date comparison showed headcount rising "from 0 to 81 (+224%)". People Ops records only start in January 2025, so the comparison period starts when the data starts. Any comparison that begins at the start of the data is now flagged as partial, with a plain warning that tells Claude headcount changes look larger than they are. *(reflection: a correct number can still mislead)*
- **First live run failed (14 Dec):** "permission denied" on Get Run Context. Newer Supabase projects don't give `service_role` access to tables you create yourself. My schema granted the browser roles read access but never granted the server role anything. Fixed with explicit grants (schema.sql section 9). *(reflection: least privilege cuts both ways; check what the server role can actually do, not just what the browser can't)*
- **Live run 1 (14 Dec, 13:08):** success. 148/74/92 records, metrics identical to the engine and Python check, 3 Sonnet 5.5 insights, 36 cited figures checked, 0 mismatches.
- **Live run 2 (13:11), nothing changed:** `reused` ×3, **0 Claude calls**. *(cost-awareness evidence)*
- **Found in Claude's live output:** "Overdue open projects have tripled (4 → 12)" and "Blocked rose 2 → 5" passed the checker because the numbers were real, but the comparison was meaningless. Those metrics are today-only snapshots, and the "previous" value was built from today's open projects. Fix (prompt v2): snapshot metrics get no comparison at all. *(reflection: the checker proves a number is real; it can't prove a comparison is fair. That's a metric-design job, not a model job)*
- **Live run 3 (13:16, prompt v2):** success, 3 new insights, all verified (34 figures checked, 0 mismatches). All three periods now say blocked or overdue counts are "today only, can't say rising or falling". The fix worked.
- **Small-sample flag (added 15 Dec, prompt v3):** in the last 30 days only 2 projects completed, and Claude had reported "on-time fell from 100% to 0%" as a headline. Every rate and average now carries its sample size (`_samples`). If the current or comparison period has fewer than 5 items (`min_sample`), there's a warning, and Claude must say so and not call it a trend. Last 30 days gets 4 flags, last 90 days 1, year to date 0. *(reflection: a correct percentage from 2 items is still a weak signal)*
- **Over-caution after the small-sample flag (run 4, 15 Dec):** Claude correctly hedged the 2-project figures, but also called 15 deals and 17 hires "a small sample". It had been given the raw counts and applied its own idea of "small", overriding the rule in code. Fix (prompt v4): the raw counts are removed from Claude's input, and only figures with a code-raised warning may be called small. *(reflection: if code owns a rule, don't hand the model the raw material to re-decide it)*
- **Run 5 (15 Dec 09:31, prompt v4):** success, all verified. Claude calls a figure a small sample only where code flagged it: last 30 days (2-project rates, offer acceptance), last 90 days (average delay), year to date (none). The fix worked.

## Dashboard (15 Dec)
- `dashboard/`: React + Vite, reads Supabase with the publishable key only (`latest_reports`, `reports`, `insights`, `data_quality_issues`, `runs`). The keys go in `.env.local` (gitignored); `.env.example` has placeholders.
- Design: "Operations forecast bulletin" (Impeccable direction, user steer: sharp edges, minimalism). Each department reads in a fixed order: headline figure, figures with tendency (Up / Down / Steady within 5% / No comparison / Today only), Outlook (Claude's note), Visibility (data confidence). Magenta is used only for caveats: small samples, data notices, stale data, failed runs.
- Tendency rules in the UI: rates move in points, not %; no % change from zero or across a sign change (shows "Up from −100" instead of "+1,150%"); snapshot metrics show "Today only".
- Freshness: "Out of date" in magenta after 36 h without a good run; a banner shows if the latest attempt failed.
- Refresh and Custom need `VITE_N8N_WEBHOOK_URL` (the production webhook; the workflow must be active). Without it, both are hidden and the page says why.
- Why the dashboard has a Breakdowns section: the brief's KPI guide lists these as required metrics. **Sales:** "Revenue by lead source: Revenue won grouped by lead source". **Project Delivery:** "Delivery load by team: Active and completed projects grouped by team". **People Ops:** "Headcount by department: Active headcount grouped by department".
- **Live run 6 (15 Dec 10:20, prompt v5):** success, 3 new insights, all verified (34 figures). No currency words; notices use proper singular and plural.
- **Webhook tested live (15 Dec):** refresh answered in 7 s with all insights reused (0 Claude calls); a custom range with start after end was refused with 400 "Custom range start is after its end."
- **Browser key checked (15 Dec):** the publishable key reads reports and insights; reading `people` is refused (42501); inserting into `runs` is refused (42501).
- **Deployed (15 Dec):** https://koya-ops-bulletin.vercel.app (Vercel project koya-ops-bulletin). The shipped JS holds only the Supabase URL, the publishable key and the webhook URL; no secret key. Webhook allowed origins narrowed from `*` to the Vercel URL plus localhost (set in the Dashboard Request node).
- **CORS checked live (15 Dec):** the Vercel URL and localhost are each echoed back as allowed; a foreign origin gets the Vercel URL back, so its browser blocks the call. *(reflection: CORS only stops other websites' browsers, not scripts. The real guards against abuse are the input checks, the 20 custom reports per hour limit and fingerprint reuse.)*

## Model trial (set up 15 Dec)
- Workflow `workflows/model-trial.json` (generator `n8n/build-model-trial.js`): one frozen input per period (last 30 days, year to date), built with the same engine and prompt as production, sent to Sonnet 5.5 low, Sonnet 5.5 medium, Haiku 5.5 low and Haiku 5.5 medium, twice each (16 calls), one at a time.
- Measured per call: input and output tokens from the API's own `usage` (output includes thinking), wall-clock time around the call, cost from those tokens at the 14 Dec prices, and the production checker's verdict. Rule checks: currency words, trend claims about blocked or overdue projects, actions with owners, small-sample mentions.
- Results go to the private table `model_trials`, which the browser cannot read.
- One difference from production: the trial calls the Messages API directly, with its own format instruction, instead of n8n's Structured Output Parser. The prompt rules and the data are identical.
- **Trial run 1 (15 Dec, execution 6994) crashed on call 16 of 16:** Haiku 5.5 on medium effort (year to date) returned a risk with `"evidence": {"0": null, "1": null}`, an object where a list belongs. The checker assumed a list and threw, so Save Trials never ran and all 15 good rows were lost. Fix at the source: `verifyInsights` now checks the shape of every list and object before reading it, and an answer in the wrong shape counts as `unavailable` in production or `parse_error` in the trial, never a crash. Production's Check Insights also gained a try/catch. *(reflection: "Claude proposes, code checks" has to include checking the shape, not just the numbers. The crash came from my checker trusting the format, not from the model. And a model that sometimes breaks the format is itself a model-choice data point.)*
- **Trial run 2 (15 Dec): measured results, 16 calls, 4 per setup (2 periods × 2 repeats):**

  | Setup | Passed checker | Input tokens | Output tokens (incl. thinking) | Avg time | Cost per report |
  |---|---|---|---|---|---|
  | Sonnet 5.5 low (production) | 4/4 | 3,827 | 2,297 | 15.3 s | 0.0306 USD |
  | Sonnet 5.5 medium | 4/4 | 3,827 | 2,419 | 16.4 s | 0.0318 USD |
  | Haiku 5.5 low | 2/4 (1 wrong shape, 1 cited a metric path that does not exist) | 3,827 | 4,148 | 18.2 s | 0.0025 USD |
  | Haiku 5.5 medium | 4/4 (but broke the shape once in trial run 1) | 3,827 | 6,696 | 29.1 s | 0.0037 USD |

  - My guesses were low: input is 3,827 tokens, not about 2,000, and output is about 2,300, not 1,500. Measuring changed the numbers.
  - Medium effort on Sonnet bought nothing measurable: same pass rate, plus 5% tokens and plus 1 s.
  - Haiku is about 10× cheaper per report, but it is slower, not faster, because it writes 2–3× more output tokens (thinking). Haiku failed 3 of 12 known calls across both runs (2 wrong shape, 1 bad citation); Sonnet failed 0 of 8.
  - None of the 16 broke the v5 currency rule. Reading the flagged sentences by hand, none claimed blocked or overdue projects were rising. The automatic "trend claim" count was unreliable: it split JSON text into sentences badly.
  - Cost in context: a run that changes all 3 periods costs about 0.09 USD on Sonnet; if the data changed every day, that is about 2.75 USD a month, against about 0.25 USD on Haiku. Unchanged days cost 0.
  - Trial cost: about 0.28 USD for run 2, and about the same for run 1, whose rows were lost.
  - Decision: keep Sonnet 5.5 low. A failed answer means leadership gets no narrative that day plus an alert; that costs more than about 2.50 USD a month. What would change it: many more reports a day, then try Haiku with one automatic retry on a failed check.
  - Caveat: 4 calls per setup is a small sample. It shows a direction, not a precise failure rate.
- **Prompt v6 (15 Dec):** rule 11 says to refer to the period by its label or dates, never as "this month", "last month" or "this quarter" unless it really is that calendar month or quarter. Before the rule, none of the 31 narratives so far mislabelled the period; "this week" and "this quarter" appeared only as deadlines inside actions. The rule makes it a requirement rather than luck.
- **Data-quality wording fixes (15 Dec), found by testing a 2025 custom range:**
  1. "34 people marked Active have not started by 2025-12-31" was wrong. Status is today's value, so it must be compared with the report date (30 June 2026), not a past period's end. Now it reads "5 people… by the report date 2026-06-30" for every period.
  2. A small-sample warning fired on "only 16 late projects" because the comparison period had 4. When only the comparison period is small, it now says the *change* is indicative, not the figure.
  3. The last "(s)" plurals are gone (deals, leads).
  - The fixed periods do not show the 2025 planted rows (missing amount, missing status), because their dates fall outside them. They are stored as record-level issues on every run and appear as period warnings in any custom range that covers them.

## Login (16 Dec)
- **Decision: sign-in only, no sign-ups.** A sign-up form would let anyone create an account and see company data. Accounts are created by the admin in Supabase (Authentication → Users), and public sign-ups are switched off.
- **Two locks, not one:** (1) Supabase login; (2) an approved-viewers list (`dashboard_viewers`). Every read rule checks `is_viewer()`, so even if sign-ups were switched back on by mistake, a stranger who signed up would see nothing. Tested as SQL roles: approved viewer sees 33 reports, signed-in stranger sees 0.
- **The webhook checks the login too.** The dashboard sends the user's login token; n8n's **Check Viewer** node asks Supabase (`check_viewer`) before any work. Missing token, fake token and the public key alone were all refused (401), tested live. Without this, someone could skip the login screen and call Update now directly.
- **Demo account for graders:** `viewer@example.com` (a reserved address that never receives mail). Password chosen by the owner and given only in the submission, never in the repo.
- **Trade-offs (reflection):** one shared demo account is fine for grading but not for a real company (no per-person audit trail); production would give each leader their own account, or use company single sign-on. The session is kept in the browser's local storage so viewers stay signed in; the token expires after an hour and refreshes itself. The login token appears in n8n's saved execution data for dashboard runs; it is short-lived, but execution data should stay private.
- **Rollout order matters:** add new rules alongside the old → deploy new dashboard → switch on new workflow → only then remove anonymous read. Each step keeps the live link working.

## Robustness round 2 (16 Dec)
- **Login finished:** old anonymous read rule removed. Checked live: the public key alone gets "permission denied" on every table; an unsigned webhook call gets 401 before any work. The 06:00 schedule fired on its own today and succeeded.
- **#1 Value sanity flags:** negative amounts, amounts > 10× the usual (median) value, dates after the report date (sales, project kickoff/completion, application), due before kickoff, start before application. Records stay in the figures but are flagged by record, and in-period ones are named to Claude and on the dashboard. **First attempt was too eager:** it flagged the 4 planned July starters' offer dates, the same thing trap 2 already reports. Offer, start and exit dates can legitimately be in the future, so only dates that cannot be (application, sales, project) are checked. Real data now raises no false alarms, so Claude's input is unchanged (no new calls). *(reflection: a check that cries wolf on known-good data trains people to ignore it)*
- **#5 Format-change guard:** if > 20% of a source's rows have no usable ID or date, the source is treated as down (old copy + alert). Simulated: sheet dates switched to DD/MM/YYYY → "148 of 148 rows… the format may have changed", alert sent. Before: Sales would silently show zero.
- **#7 Paging check:** People Ops treated as down if the API sends fewer records than its own total. Simulated 50 of 92 → down + alert. Before: headcount silently low.
- **#6 Run lock + refresh cooldown:** `begin_run` in Supabase, atomic. Dashboard requests refused (409) while another update runs; Update now limited to once per 5 minutes (429); scheduled and manual runs always proceed but take the lock; any finished or crashed run releases it (database trigger), otherwise it expires after 10 minutes. Tested 6 cases in a rolled-back transaction; the first version had a bug (release set the expiry to "now", which never passes inside one transaction) and was fixed to clear it completely.
- **Scale #3:** bad-records list capped at 200 with the true total shown ("Showing the first 200 of N") instead of silently stopping at Supabase's 1,000-row default.
- **#15 .gitignore** at the top level; personal IDs moved out of the build script into `n8n/ids.local.json` (ignored). Secret scan: no keys, tokens or personal email anywhere in the project.
- **Not done (documented):** data issues are still re-added on every run (fine at this size; at 10k rows ≈ 1,200 rows a day); incremental loads; custom ranges re-fetch all sources.
- **Failure drill A, first live run (16 Dec 10:42):** sheet ID broken → run `partial`, Sales on last good copy, alert email arrived. The normal run just before (10:37) reused all 3 insights: **0 Claude calls**.
- **Bug found by the drill:** the alert also said Claude's numbers did not match for 30 and 90 days. They did match (revenue won 34,200 is right); Claude had written the metric name as `metrics.sales.revenue_won` (the input shows figures under a "metrics" heading) and the checker only knew `sales.revenue_won`. Same "bad path" failure Haiku had in the trial. Fixed: both spellings accepted, value must still match; regression test added. *(reflection: a checker that is stricter than it needs to be raises false alarms, and false alarms teach people to ignore alerts. The drill found it, not a unit test.)*
- **Alert emails rewritten for the reader:** subject names the actual problem ("Operations bulletin: Sales data could not be updated"), and each problem says what happened, what leaders see now, and what to do, with advice matched to the cause (missing sheet, renamed column, date format change, API paging, Claude down). Crash email follows the same pattern. Before: `source_down:sales, insights_unverified`, status "partial", period keys like `last_30`.
- **Failure drill B (crash), 16 Dec:** first attempt from the editor sent no crash email, because **n8n only runs the error workflow for automatic (production) runs**, never for "Execute workflow" in the editor. My drill instructions missed this. *(reflection: a failure path never triggered the real way is not tested yet.)* Re-run through the live webhook (Update now with a broken Supabase URL published): 2 failed runs recorded (10:58, 10:59) with step + error, `trigger = refresh`, crash email arrived, run lock released. The crash workflow still emails even if recording the failure in Supabase fails.
- **Known limitation:** crash emails are not throttled (two presses → two emails). Left as is: each comes from a real attempt and the schedule can only crash once a day.
- **Skip unchanged sources (16 Dec), answering Week 1's "why re-read everything" feedback:** each cleaned source gets a fingerprint; if it matches the last good run's, nothing is re-sent or re-saved; one statement marks the stored rows "confirmed now" so the last-good-copy time stays true. Record-level problems became a current list per source (replaced only when that source changes) instead of being appended every run; a one-time tidy-up kept the current 12. Simulated: unchanged run payload 150 KB → 26 KB, 0 record writes. Note the sources are still *read* every run: none of them offers a "changed since" filter we can rely on (the Sheet has none; the API filter matches any date), and at 314 rows a full read costs a few seconds. At scale: Airtable's last-modified field and a sheet "updated_at" column would allow true incremental reads.
- **Bug caught by the rolled-back SQL test before any run hit it:** `v_changed || 'sales'` in PL/pgSQL is read as joining two arrays, so any run that saved a source would have crashed. Fixed with `array_append`; live for ~5 minutes with no runs in between. *(reflection: test the database function itself, not only the code that calls it.)*
- **Second bug, found by the live run (16 Dec 11:31):** Supabase's API refuses any UPDATE without a WHERE clause (its built-in guard against changing every row by mistake). The "confirm unchanged rows" step had none, so the save failed. My rolled-back SQL test ran directly in the database, where that guard is not active, so it passed there. Nothing was half-saved (the save is all-or-nothing); the run lock the failed run left behind was cleared. Fixed with a real WHERE (`last_run_id is distinct from v_run`), and every UPDATE/DELETE in all functions checked for one. *(reflection: test through the same path production uses; a test that skips a layer can pass while the real thing fails. Two bugs in one small change, both caught before a scheduled run hit them, is the case for running drills live.)*
- **16 Dec, from comparing edge-case lists with a classmate's agent:**
  - **Unverified summaries were reused.** A summary whose numbers failed the check was saved under its fingerprint and reused on every run until the data changed. Now `find_insights` only returns verified answers, so the next run asks Claude again, and `save_run` lets a clean retry replace the unverified one. Cost: at most one extra call per period per run while Claude keeps failing the check. Tested in a rolled-back transaction as service_role.
  - **Old open deals were invisible.** Filtering by period hid open deals dated earlier: 45 of 55 open deals fall before the 90-day window. New `outside_period` warning on Sales gives the count and value and asks whether they are still live. The figures follow the brief (filter first); the warning shows the blind spot.
  - Checked and not a problem: hung runs leave no stuck row, because a run is only written at the end in one save, and the lock expires. Gap: a hung run is only visible in n8n's execution list.
