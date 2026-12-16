-- Koya Week 2: database functions called by n8n (run after schema.sql; safe to re-run)
-- n8n calls these with the secret/service_role key. Browser roles cannot run them.

-- 1. Everything the workflow needs to know before it starts, in ONE call
create or replace function get_run_context()
returns jsonb
language sql stable
security invoker
set search_path = public
as $$
  select jsonb_build_object(
    'last_good_run', (select to_jsonb(r) from runs r where r.status in ('success','partial')
                      order by r.started_at desc limit 1),
    -- last good copy of each source: used only if that source is down this run
    'stored', jsonb_build_object(
      'sales',    coalesce((select jsonb_agg(to_jsonb(s) - 'raw' - 'last_run_id' - 'updated_at') from sales_records s), '[]'::jsonb),
      'projects', coalesce((select jsonb_agg(to_jsonb(p) - 'raw' - 'last_run_id' - 'updated_at') from projects p), '[]'::jsonb),
      'people',   coalesce((select jsonb_agg(to_jsonb(e) - 'raw' - 'last_run_id' - 'updated_at') from people e), '[]'::jsonb)
    ),
    'stored_as_of', jsonb_build_object(
      'sales',    (select max(updated_at) from sales_records),
      'projects', (select max(updated_at) from projects),
      'people',   (select max(updated_at) from people)
    ),
    'custom_reports_last_hour', (select count(*) from reports
                                 where period_key = 'custom' and created_at > now() - interval '1 hour'),
    'alert_log', coalesce((select jsonb_object_agg(alert_key, last_sent_at) from alert_log), '{}'::jsonb)
  );
$$;

-- 2. Insights already written for these fingerprints (reuse => no Claude call)
create or replace function find_insights(p_fingerprints text[])
returns setof insights
language sql stable
security invoker
set search_path = public
as $$
  -- Only verified answers are reused; an unverified one makes the next run ask Claude again
  select * from insights
  where fingerprint = any(p_fingerprints)
    and coalesce(jsonb_array_length(verification->'evidence_mismatches'), 0) = 0
    and coalesce(jsonb_array_length(verification->'unmatched_numbers'), 0) = 0;
$$;

-- 3. Save a whole run in ONE transaction: all of it is saved, or none of it
create or replace function save_run(p jsonb)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  v_run uuid;
  v_rep uuid;
  r     jsonb;
  v_ids jsonb := '{}'::jsonb;
  v_changed text[] := '{}';
begin
  insert into runs (trigger, status, source_status, error, started_at, finished_at)
  values (p->>'trigger', p->>'status', coalesce(p->'source_status', '{}'::jsonb), p->>'error',
          coalesce((p->>'started_at')::timestamptz, now()), now())
  returning id into v_run;

  -- Each source arrives as: a list (changed: save it), "unchanged" (only confirm the stored copy), or null (down: keep old copy)
  if jsonb_typeof(p->'records'->'sales') = 'array' then
    v_changed := array_append(v_changed, 'sales');
    insert into sales_records (lead_id, record_date, status, deal_amount, marketing_spend, lead_source, issues, raw, last_run_id, updated_at)
    select x.lead_id, x.record_date, x.status, x.deal_amount, x.marketing_spend, x.lead_source,
           coalesce(x.issues, '{}'), x.raw, v_run, now()
    from jsonb_populate_recordset(null::sales_records, p->'records'->'sales') x
    on conflict (lead_id) do update set
      record_date = excluded.record_date, status = excluded.status, deal_amount = excluded.deal_amount,
      marketing_spend = excluded.marketing_spend, lead_source = excluded.lead_source, issues = excluded.issues,
      raw = excluded.raw, last_run_id = excluded.last_run_id, updated_at = excluded.updated_at;
  elsif p->'records'->>'sales' = 'unchanged' then
    update sales_records set updated_at = now(), last_run_id = v_run where last_run_id is distinct from v_run; -- Supabase refuses an UPDATE with no WHERE over its API
  end if;

  if jsonb_typeof(p->'records'->'projects') = 'array' then
    v_changed := array_append(v_changed, 'projects');
    insert into projects (project_id, project_name, team, owner, kickoff_date, due_date, completed_date, status,
                          budgeted_cost, actual_cost, issues, raw, last_run_id, updated_at)
    select x.project_id, x.project_name, x.team, x.owner, x.kickoff_date, x.due_date, x.completed_date, x.status,
           x.budgeted_cost, x.actual_cost, coalesce(x.issues, '{}'), x.raw, v_run, now()
    from jsonb_populate_recordset(null::projects, p->'records'->'projects') x
    on conflict (project_id) do update set
      project_name = excluded.project_name, team = excluded.team, owner = excluded.owner,
      kickoff_date = excluded.kickoff_date, due_date = excluded.due_date, completed_date = excluded.completed_date,
      status = excluded.status, budgeted_cost = excluded.budgeted_cost, actual_cost = excluded.actual_cost,
      issues = excluded.issues, raw = excluded.raw, last_run_id = excluded.last_run_id, updated_at = excluded.updated_at;
  elsif p->'records'->>'projects' = 'unchanged' then
    update projects set updated_at = now(), last_run_id = v_run where last_run_id is distinct from v_run; -- Supabase refuses an UPDATE with no WHERE over its API
  end if;

  if jsonb_typeof(p->'records'->'people') = 'array' then
    v_changed := array_append(v_changed, 'people');
    insert into people (employee_id, department, role, application_date, offer_accepted_date, start_date, exit_date,
                        status, issues, raw, last_run_id, updated_at)
    select x.employee_id, x.department, x.role, x.application_date, x.offer_accepted_date, x.start_date, x.exit_date,
           x.status, coalesce(x.issues, '{}'), x.raw, v_run, now()
    from jsonb_populate_recordset(null::people, p->'records'->'people') x
    on conflict (employee_id) do update set
      department = excluded.department, role = excluded.role, application_date = excluded.application_date,
      offer_accepted_date = excluded.offer_accepted_date, start_date = excluded.start_date,
      exit_date = excluded.exit_date, status = excluded.status, issues = excluded.issues,
      raw = excluded.raw, last_run_id = excluded.last_run_id, updated_at = excluded.updated_at;
  elsif p->'records'->>'people' = 'unchanged' then
    update people set updated_at = now(), last_run_id = v_run where last_run_id is distinct from v_run; -- Supabase refuses an UPDATE with no WHERE over its API
  end if;

  insert into insights (fingerprint, model, effort, content, verification)
  select x.fingerprint, x.model, x.effort, x.content, coalesce(x.verification, '{}'::jsonb)
  from jsonb_to_recordset(coalesce(p->'insights', '[]'::jsonb))
       as x(fingerprint text, model text, effort text, content jsonb, verification jsonb)
  on conflict (fingerprint) do update
    set model = excluded.model, effort = excluded.effort, content = excluded.content,
        verification = excluded.verification, created_at = now()
    where coalesce(jsonb_array_length(insights.verification->'evidence_mismatches'), 0) > 0
       or coalesce(jsonb_array_length(insights.verification->'unmatched_numbers'), 0) > 0; -- a clean retry replaces an unverified answer

  for r in select * from jsonb_array_elements(coalesce(p->'reports', '[]'::jsonb)) loop
    insert into reports (run_id, period_key, period_start, period_end, compare_start, compare_end,
                         metrics, previous_metrics, source_freshness, fingerprint, insight_id, insight_status)
    values (v_run, r->>'period_key', (r->>'period_start')::date, (r->>'period_end')::date,
            (r->>'compare_start')::date, (r->>'compare_end')::date,
            r->'metrics', r->'previous_metrics', coalesce(r->'source_freshness', '{}'::jsonb), r->>'fingerprint',
            case when r->>'insight_status' in ('ok','reused','unverified')
                 then (select i.id from insights i where i.fingerprint = r->>'fingerprint') end,
            r->>'insight_status')
    returning id into v_rep;
    v_ids := v_ids || jsonb_build_object(r->>'period_key', v_rep);

    insert into data_quality_issues (run_id, report_id, source, record_id, issue_type, field, detail, affects)
    select v_run, v_rep, x.source, x.record_id, x.issue_type, x.field, x.detail, x.affects
    from jsonb_to_recordset(coalesce(r->'warnings', '[]'::jsonb))
         as x(source text, record_id text, issue_type text, field text, detail text, affects text);
  end loop;

  -- Record-level problems are a CURRENT list per source: replaced when that source changed, untouched otherwise
  delete from data_quality_issues where report_id is null and source = any(v_changed);
  insert into data_quality_issues (run_id, report_id, source, record_id, issue_type, field, detail, affects)
  select v_run, null, x.source, x.record_id, x.issue_type, x.field, x.detail, x.affects
  from jsonb_to_recordset(coalesce(p->'record_issues', '[]'::jsonb))
       as x(source text, record_id text, issue_type text, field text, detail text, affects text)
  where x.source = any(v_changed);

  insert into alert_log (alert_key, last_sent_at, last_detail)
  select x.alert_key, now(), x.detail
  from jsonb_to_recordset(coalesce(p->'alerts_sent', '[]'::jsonb)) as x(alert_key text, detail text)
  on conflict (alert_key) do update set last_sent_at = excluded.last_sent_at, last_detail = excluded.last_detail;

  return jsonb_build_object('run_id', v_run, 'report_ids', v_ids);
end;
$$;

-- Functions are executable by PUBLIC by default in Postgres: lock them to the server key only
revoke execute on function get_run_context()      from public, anon, authenticated;
revoke execute on function find_insights(text[])  from public, anon, authenticated;
revoke execute on function save_run(jsonb)         from public, anon, authenticated;
grant  execute on function get_run_context()      to service_role;
grant  execute on function find_insights(text[])  to service_role;
grant  execute on function save_run(jsonb)         to service_role;
