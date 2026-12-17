-- Koya Week 2: AI Operations Reporting System
-- Run once in Supabase > SQL Editor. Safe to re-run (IF NOT EXISTS / OR REPLACE).
--
-- Who can do what:
--   n8n       -> secret / service_role key: reads and writes everything (bypasses RLS)
--   dashboard -> publishable / anon key:   reads ONLY reports, insights, quality notes, runs
--   Raw records (incl. People Ops employee rows) are never readable from the browser.

-- ───────────────────────── 1. Runs: one row per workflow run ─────────────────────────
create table if not exists runs (
  id            uuid primary key default gen_random_uuid(),
  trigger       text not null check (trigger in ('schedule','manual','refresh','custom')),
  status        text not null default 'running'
                check (status in ('running','success','partial','failed')),
  source_status jsonb not null default '{}'::jsonb,  -- {"sales":{"ok":true,"rows":148}, ...}
  error         text,
  started_at    timestamptz not null default now(),
  finished_at   timestamptz
);

-- ───────────────── 2. Cleaned source records: upserted on source ID ─────────────────
-- raw = the row exactly as the source sent it; typed columns are null when invalid.
-- issues = plain-English problems found on this row, e.g. {"invalid date: 2026-02-30"}.
-- These also act as the "last good copy" if a source is down on a later run.

create table if not exists sales_records (
  lead_id          text primary key,
  record_date      date,
  status           text,
  deal_amount      numeric,
  marketing_spend  numeric,
  lead_source      text,
  issues           text[] not null default '{}',
  raw              jsonb not null,
  last_run_id      uuid references runs(id),
  updated_at       timestamptz not null default now()
);

create table if not exists projects (
  project_id       text primary key,
  project_name     text,
  team             text,
  owner            text,
  kickoff_date     date,
  due_date         date,
  completed_date   date,
  status           text,
  budgeted_cost    numeric,
  actual_cost      numeric,
  issues           text[] not null default '{}',
  raw              jsonb not null,
  last_run_id      uuid references runs(id),
  updated_at       timestamptz not null default now()
);

create table if not exists people (
  employee_id          text primary key,
  department           text,
  role                 text,
  application_date     date,
  offer_accepted_date  date,
  start_date           date,
  exit_date            date,
  status               text,
  issues               text[] not null default '{}',
  raw                  jsonb not null,
  last_run_id          uuid references runs(id),
  updated_at           timestamptz not null default now()
);

-- ─────────── 3. Insights: one row per unique set of metrics (the cost saver) ───────────
-- fingerprint = hash of (metrics + prompt version + model). Same fingerprint => reuse, no Claude call.
create table if not exists insights (
  id            uuid primary key default gen_random_uuid(),
  fingerprint   text not null unique,
  model         text not null,
  effort        text,
  content       jsonb not null,              -- executive_summary, risks, actions, data_quality_warnings, department_notes
  verification  jsonb not null default '{}'::jsonb,  -- which cited numbers matched / didn't
  created_at    timestamptz not null default now()
);

-- ─────────────────────── 4. Reports: one row per run × period ───────────────────────
create table if not exists reports (
  id                uuid primary key default gen_random_uuid(),
  run_id            uuid not null references runs(id) on delete cascade,
  period_key        text not null check (period_key in ('last_30','last_90','ytd','custom')),
  period_start      date not null,
  period_end        date not null,
  compare_start     date,
  compare_end       date,
  metrics           jsonb not null,           -- {"sales":{...},"projects":{...},"people":{...}}
  previous_metrics  jsonb,
  source_freshness  jsonb not null default '{}'::jsonb, -- {"sales":"2026-12-14T06:00Z", ...} as-of per department
  fingerprint       text,
  insight_id        uuid references insights(id),
  insight_status    text not null default 'unavailable'
                    check (insight_status in ('ok','reused','unverified','unavailable')),
  created_at        timestamptz not null default now(),
  check (period_start <= period_end),
  unique (run_id, period_key, period_start, period_end)
);
create index if not exists reports_latest_idx on reports (period_key, created_at desc);

-- ───────────────────────── 5. Data quality issues ─────────────────────────
-- report_id null  => record-level issue (e.g. LEAD-BAD-DATE has an invalid date)
-- report_id set   => period-level issue (e.g. "1 Closed Won deal skipped from revenue", "no exits in period")
create table if not exists data_quality_issues (
  id          bigint generated always as identity primary key,
  run_id      uuid not null references runs(id) on delete cascade,
  report_id   uuid references reports(id) on delete cascade,
  source      text not null check (source in ('sales','projects','people','system')),
  record_id   text,
  issue_type  text not null,   -- blank_date | invalid_date | missing_status | missing_amount | missing_cost | skipped_from_metric | no_records | source_unavailable
  field       text,
  detail      text not null,   -- plain English
  affects     text,            -- which metric(s) it affects
  created_at  timestamptz not null default now()
);
create index if not exists dq_run_idx on data_quality_issues (run_id);

-- ───────────────── 6. Alert throttle: at most one alert per key per window ─────────────────
create table if not exists alert_log (
  alert_key     text primary key,   -- e.g. 'source_down:projects', 'claude_failed'
  last_sent_at  timestamptz not null,
  last_detail   text
);

-- ───────────────── 7. Dashboard view: latest good report per fixed period ─────────────────
create or replace view latest_reports
with (security_invoker = true) as
select distinct on (r.period_key)
  r.id, r.period_key, r.period_start, r.period_end, r.compare_start, r.compare_end,
  r.metrics, r.previous_metrics, r.source_freshness, r.insight_status, r.created_at,
  i.content as insights, i.verification, i.model,
  ru.status as run_status, ru.finished_at as run_finished_at
from reports r
join runs ru on ru.id = r.run_id
left join insights i on i.id = r.insight_id
where ru.status in ('success','partial')
  and r.period_key <> 'custom'
order by r.period_key, r.created_at desc;

-- ───────────────────────── 8. Row Level Security ─────────────────────────
alter table runs                 enable row level security;
alter table sales_records        enable row level security;
alter table projects             enable row level security;
alter table people               enable row level security;
alter table insights             enable row level security;
alter table reports              enable row level security;
alter table data_quality_issues  enable row level security;
alter table alert_log            enable row level security;

-- Browser roles: no access by default, then read-only on what the dashboard shows.
revoke all on runs, sales_records, projects, people, insights, reports,
              data_quality_issues, alert_log, latest_reports
  from anon, authenticated;

grant select on runs, insights, reports, data_quality_issues, latest_reports to anon, authenticated;

drop policy if exists "dashboard read" on runs;
drop policy if exists "dashboard read" on insights;
drop policy if exists "dashboard read" on reports;
drop policy if exists "dashboard read" on data_quality_issues;
create policy "dashboard read" on runs                for select to anon, authenticated using (true);
create policy "dashboard read" on insights            for select to anon, authenticated using (true);
create policy "dashboard read" on reports             for select to anon, authenticated using (true);
create policy "dashboard read" on data_quality_issues for select to anon, authenticated using (true);
-- No insert/update/delete policies exist, so the browser cannot write anything.
-- sales_records, projects, people, alert_log have no policies at all: browser cannot read them.

-- ───────────────── 9. n8n (service_role): full access ─────────────────
-- Newer Supabase projects do NOT grant service_role access to tables you create yourself.
-- Without this, every n8n call fails with "permission denied" (found on the first live run).
grant usage on schema public to service_role;

grant select, insert, update, delete on
  runs, sales_records, projects, people, insights, reports,
  data_quality_issues, alert_log
  to service_role;
grant select on latest_reports to service_role;
grant usage, select on all sequences in schema public to service_role;

-- RPCs called by n8n: get_run_context, find_insights, save_run (see functions.sql)
grant execute on all functions in schema public to service_role;

-- Keep the browser from calling the RPCs (Postgres lets PUBLIC run new functions by default)
revoke execute on all functions in schema public from public, anon, authenticated;

-- Apply the same rules to anything created later
alter default privileges in schema public grant select, insert, update, delete on tables to service_role;
alter default privileges in schema public grant usage, select on sequences to service_role;
alter default privileges in schema public grant execute on functions to service_role;
alter default privileges in schema public revoke execute on functions from public, anon, authenticated;

-- ───────────────── 10. Model comparison results (private) ─────────────────
-- Filled by the "Model Trial" workflow: one row per Claude call, with measured tokens, time and cost.
create table if not exists model_trials (
  id            uuid primary key default gen_random_uuid(),
  created_at    timestamptz not null default now(),
  batch         text not null,
  period_key    text not null,
  model         text not null,
  effort        text not null,
  repeat_no     int not null default 1,
  prompt_version text,
  status        text not null check (status in ('ok','unverified','parse_error','api_error')),
  input_tokens  int,
  output_tokens int,
  latency_ms    int,
  cost_usd      numeric(10,6),
  stop_reason   text,
  verification  jsonb,
  checks        jsonb,
  content       jsonb,
  error         text
);
alter table model_trials enable row level security;
revoke all on model_trials from anon, authenticated;
grant select, insert, update, delete on model_trials to service_role;

-- ───────────────── 11. Login: approved viewers only ─────────────────
-- Accounts are created by the admin in Supabase (Authentication → Users); public sign-ups are OFF.
-- Second lock: even a signed-in user sees nothing unless their email is on this list.
create table if not exists dashboard_viewers (
  email text primary key check (email = lower(email)),
  added_at timestamptz not null default now(),
  note text
);
alter table dashboard_viewers enable row level security;
revoke all on dashboard_viewers from anon, authenticated;
grant select, insert, update, delete on dashboard_viewers to service_role;

insert into dashboard_viewers (email, note) values ('viewer@example.com', 'Demo account for graders')
on conflict (email) do nothing;

create or replace function is_viewer() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from dashboard_viewers
    where email = lower(coalesce(auth.jwt() ->> 'email', ''))
  );
$$;
revoke execute on function is_viewer() from public, anon;
grant execute on function is_viewer() to authenticated, service_role;

-- n8n calls this with the user's token to check a dashboard request.
create or replace function check_viewer() returns json
language sql stable security definer set search_path = public as $$
  select json_build_object('viewer', is_viewer());
$$;
revoke execute on function check_viewer() from public, anon;
grant execute on function check_viewer() to authenticated, service_role;

drop policy if exists "dashboard read" on runs;
drop policy if exists "dashboard read" on insights;
drop policy if exists "dashboard read" on reports;
drop policy if exists "dashboard read" on data_quality_issues;
drop policy if exists "viewer read" on runs;
drop policy if exists "viewer read" on insights;
drop policy if exists "viewer read" on reports;
drop policy if exists "viewer read" on data_quality_issues;
create policy "viewer read" on runs                for select to authenticated using (is_viewer());
create policy "viewer read" on insights            for select to authenticated using (is_viewer());
create policy "viewer read" on reports             for select to authenticated using (is_viewer());
create policy "viewer read" on data_quality_issues for select to authenticated using (is_viewer());

-- The browser's anonymous key can no longer read anything.
revoke select on runs, insights, reports, data_quality_issues, latest_reports from anon;

-- ───────────────── 12. Run lock and refresh cooldown ─────────────────
-- Dashboard requests are refused while another update runs (409), and "Update now" is limited
-- to once every few minutes (429). Scheduled and manual runs always proceed but still take the lock.
create table if not exists run_lock (
  id int primary key default 1 check (id = 1),
  holder text,
  locked_at timestamptz,
  locked_until timestamptz not null default '-infinity'
);
insert into run_lock (id) values (1) on conflict do nothing;
alter table run_lock enable row level security;
revoke all on run_lock from anon, authenticated;
grant select, insert, update, delete on run_lock to service_role;

create or replace function begin_run(p_trigger text, p_lock_minutes int default 10, p_cooldown_minutes int default 5)
returns jsonb language plpgsql set search_path = public as $$
declare
  v_last timestamptz;
  v_ago int;
  v_wait int;
  v_got int;
begin
  if p_trigger = 'refresh' then
    select max(coalesce(finished_at, started_at)) into v_last
    from runs where status in ('success', 'partial') and trigger = 'refresh'; -- only dashboard presses count; runs by hand or on schedule don't start the cooldown;
    if v_last > now() - make_interval(mins => p_cooldown_minutes) then
      v_ago := floor(extract(epoch from now() - v_last) / 60)::int;
      v_wait := greatest(1, p_cooldown_minutes - v_ago);
      return jsonb_build_object('ok', false, 'http_status', 429, 'message',
        format('The bulletin was updated from the dashboard %s. To avoid repeat work, Update now can be used once every %s minutes. Try again in %s minute%s.',
               case when v_ago = 0 then 'less than a minute ago' when v_ago = 1 then '1 minute ago' else v_ago || ' minutes ago' end,
               p_cooldown_minutes, v_wait, case when v_wait = 1 then '' else 's' end));
    end if;
  end if;

  -- Atomic: two requests at the same moment cannot both get the lock.
  update run_lock set holder = p_trigger, locked_at = now(), locked_until = now() + make_interval(mins => p_lock_minutes)
  where id = 1 and (locked_until < now() or p_trigger not in ('refresh', 'custom'))
  returning 1 into v_got;

  if v_got is null then
    return jsonb_build_object('ok', false, 'http_status', 409, 'message',
      'Another update is already running. Try again in a minute.');
  end if;
  return jsonb_build_object('ok', true);
end;
$$;
revoke execute on function begin_run(text, int, int) from public, anon, authenticated;
grant execute on function begin_run(text, int, int) to service_role;

-- Any finished run (saved by save_run, or recorded as failed by the crash workflow) releases the lock.
-- If n8n dies without either, the lock simply expires.
create or replace function release_run_lock() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update run_lock set holder = null, locked_until = '-infinity' where id = 1;
  return new;
end;
$$;
revoke execute on function release_run_lock() from public, anon, authenticated;
drop trigger if exists runs_release_lock on runs;
create trigger runs_release_lock after insert on runs for each row execute function release_run_lock();
