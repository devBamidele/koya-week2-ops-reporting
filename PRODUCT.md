# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

React + Vite, deployed to Vercel (agreed 14 Dec). Reads Supabase directly from the browser with the publishable (anon) key; Row Level Security allows read-only access to `latest_reports`, `reports`, `insights`, `data_quality_issues`, `runs`. Actions (refresh, custom range) POST to an n8n webhook.

## Users

Koya Talent's leadership team: busy executives who check the business at their desk (laptop/desktop) and between meetings (phone). Their job: in under a minute, know what changed, what is at risk, what to do next, and how far to trust the numbers. Secondary viewers: Koya Academy graders, who judge it as if they were this client.

## Product Purpose

Replaces a manual reporting chore (exports, copy-paste cleanup, one-off analysis across Google Sheets, Airtable and an internal API) with an automatically refreshed, trustworthy operations report covering Sales, Project Delivery and People Ops. Success: a leader picks a period and immediately sees the numbers, a plain-English summary, risks with their evidence, recommended actions, and honest data-quality caveats.

## Positioning

Every figure is calculated by code; Claude only explains it, and every number Claude cites is checked against the data before it is shown. The dashboard says plainly what it cannot know (no status history, small samples, a source that is down) instead of presenting confident guesses.

## Operating Context

- Reports are anchored to a reference date of 30 June 2026 (the data ends then); periods: last 30 days, last 90 days, year to date (precomputed daily at 06:00), plus custom ranges (computed on demand).
- Each report compares with a previous period; some metrics are today-only snapshots with no comparison by design.
- Insight status per report: ok, reused, unverified, unavailable. Source freshness per department; a stale run (> 36 h) must be visible.
- Custom ranges are limited to 2025-01-01 to 2026-06-30 and 20 per hour.

## Capabilities and Constraints

- Read-only in the browser; no keys other than the publishable key; no employee-level data is readable (record tables are private).
- Amounts have no currency in the source data; do not add a currency symbol.
- Labels must not say "this month" unless the period is a calendar month; use "New hires", "Exits", "Active headcount".
- Data is fictional test data.

## Evidence on Hand

Live data in the Supabase project (3 fixed-period reports with verified Claude insights as of 15 Dec 2026). No logos, testimonials or brand assets exist; none may be invented.

## Product Principles

1. Numbers first, interpretation second, and always traceable to its evidence.
2. Say what the data cannot show; never dress uncertainty up as a trend.
3. Calm under failure: a down source or failed analysis is labelled, never hidden or shown as zero.
4. One-minute read for an executive; detail available, not imposed.

## Accessibility & Inclusion

No specific standard was set; aim for WCAG 2.2 AA (contrast, keyboard, reduced motion), and never use colour as the only signal for status.
