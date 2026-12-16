// Puts the whole run together for ONE all-or-nothing save, and decides which alerts to send.
const S = $('Settings').first().json;
const ctx = $('Get Run Context').first().json;
const built = $('Build Reports').all().map((i) => i.json);
const run = built[0].run;
const cached = Object.fromEntries($('Find Cached Insights').all().map((i) => i.json).filter((x) => x && x.fingerprint).map((x) => [x.fingerprint, x]));
let checked = [];
try { checked = $('Check Insights').all().map((i) => i.json); } catch (e) { checked = []; } // not run when every period was cached
const byPeriod = Object.fromEntries(checked.map((c) => [c.period_key, c]));

const newInsights = [];
const reports = built.map((b) => {
  let status = 'unavailable';
  if (cached[b.fingerprint]) status = 'reused';
  else if (byPeriod[b.period_key]) {
    const c = byPeriod[b.period_key];
    status = c.status;
    if (c.content && (c.status === 'ok' || c.status === 'unverified')) {
      newInsights.push({ fingerprint: b.fingerprint, model: S.claude_model, effort: S.claude_effort, content: c.content, verification: c.verification });
    }
  }
  return { ...b.report, insight_status: status };
});

const failed = Object.entries(run.source_status).filter(([, s]) => !s.ok);
const noData = Object.values(run.source_status).every((s) => !s.ok && !s.used_fallback);
const badInsights = reports.filter((r) => r.insight_status === 'unavailable' || r.insight_status === 'unverified');
const runStatus = noData ? 'failed' : failed.length || badInsights.length ? 'partial' : 'success';

// ── Alerts: at most one per problem every N hours, written for the person who has to act on them ──
const cooldownH = Number(S.alert_cooldown_hours) || 3;
const cooldownMs = cooldownH * 3600000;
const SOURCE = {
  sales: { name: 'Sales data', where: 'the Sales Google Sheet' },
  projects: { name: 'Project Delivery data', where: 'the Airtable project base' },
  people: { name: 'People Ops data', where: 'the People Ops API' },
};
const PERIOD = { last_30: 'last 30 days', last_90: 'last 90 days', ytd: 'year to date', custom: 'custom range' };
const TRIGGER = { schedule: 'daily 06:00 run', manual: 'run by hand in n8n', refresh: 'Update now on the dashboard', custom: 'custom range from the dashboard' };
const when = (iso) => iso ? new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }) + ' UTC' : 'unknown time';
const list = (xs) => xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`;

// What to do depends on why the source failed
function sourceAdvice(name, reason) {
  const r = String(reason);
  if (/could not be fetched/.test(r)) return name === 'people'
    ? 'Check the People Ops API address in the workflow Settings and whether the API is up. If it is a temporary outage, the next run retries on its own.'
    : `Check that ${SOURCE[name].where} still exists, that the ID in the workflow Settings is right, and that the n8n connection to it has not expired.`;
  if (/returned no rows/.test(r)) return `Check that ${SOURCE[name].where} still holds its data (not emptied, moved or filtered).`;
  if (/missing expected column/.test(r)) return 'A column was renamed or removed. Restore the original column name(s), then run the update again.';
  if (/down from/.test(r)) return 'Many rows disappeared since the last run. Check whether they were deleted by mistake before trusting the new numbers.';
  if (/format may have changed/.test(r)) return 'Most rows have no usable date or ID. Someone may have changed the date format (it must be YYYY-MM-DD) or the ID column.';
  if (/splitting results into pages/.test(r)) return 'The API now sends its data in pages. The workflow needs a small change to read every page; until then People Ops figures stay on the saved copy.';
  return 'Open the latest run in n8n (Executions) to see the details.';
}

const candidates = failed.map(([name, st]) => ({
  alert_key: `source_down:${name}`,
  detail: `${SOURCE[name].name} ${st.reason}`,
  title: `${SOURCE[name].name} could not be updated`,
  happened: `${SOURCE[name].name} ${st.reason}.`,
  sees: st.used_fallback
    ? `${SOURCE[name].name.replace(' data', '')} figures from the last good copy (${when(ctx.stored_as_of && ctx.stored_as_of[name])}), with a notice saying so.`
    : `No ${SOURCE[name].name.replace(' data', '')} figures at all, with a notice explaining why. (There was no earlier copy to fall back on.)`,
  todo: sourceAdvice(name, st.reason),
}));
const unavailable = reports.filter((r) => r.insight_status === 'unavailable').map((r) => PERIOD[r.period_key] || r.period_key);
if (unavailable.length) candidates.push({
  alert_key: 'claude_unavailable',
  detail: `Claude could not write insights for ${unavailable.join(', ')}`,
  title: `The written summary could not be produced (${list(unavailable)})`,
  happened: 'Claude did not return a usable summary. All figures were still calculated and saved.',
  sees: 'Every figure as normal. Where the written summary would be, a note says it is unavailable for this update.',
  todo: 'Check the Anthropic account (credit balance and API key). If it was a temporary outage, the next run tries again on its own.',
});
const unverified = reports.filter((r) => r.insight_status === 'unverified').map((r) => PERIOD[r.period_key] || r.period_key);
if (unverified.length) candidates.push({
  alert_key: 'insights_unverified',
  detail: `Claude quoted numbers that did not match for ${unverified.join(', ')}`,
  title: `The written summary is marked "unverified" (${list(unverified)})`,
  happened: 'The automatic check could not match one or more figures in Claude\'s summary to the calculated data.',
  sees: 'The figures themselves are unaffected. The written summary is shown with an "unverified" label.',
  todo: 'Nothing urgent. Read the flagged summary on the dashboard; if this keeps happening, look at the latest run in n8n.',
});
const alerts = candidates.filter((a) => {
  const last = ctx.alert_log && ctx.alert_log[a.alert_key];
  return !last || Date.now() - new Date(last).getTime() > cooldownMs;
});

const payload = { trigger: run.trigger, status: runStatus, started_at: run.started_at, source_status: run.source_status,
  error: null, records: run.records, insights: newInsights, reports, record_issues: run.record_issues,
  alerts_sent: alerts.map((a) => ({ alert_key: a.alert_key, detail: a.detail })) };

const outcome = { success: 'was fully updated', partial: 'was updated, but part of it needs attention', failed: 'could not be updated' }[runStatus];
const subject = runStatus === 'failed'
  ? 'Operations bulletin was not updated'
  : alerts.length === 1 ? `Operations bulletin: ${alerts[0].title}`
  : `Operations bulletin: ${alerts.length} things need attention`;
const dash = String(S.dashboard_url || '').startsWith('http') ? `\nDashboard: ${S.dashboard_url}` : '';
const body = [
  `The operations bulletin ${outcome}.`,
  `Update: ${when(run.started_at)} (${TRIGGER[run.trigger] || run.trigger})`,
  '',
  ...alerts.flatMap((a, i) => [
    `${alerts.length > 1 ? `${i + 1}. ` : ''}${a.title}`,
    `   What happened: ${a.happened}`,
    `   What leaders see now: ${a.sees}`,
    `   What to do: ${a.todo}`,
    '',
  ]),
  `You will not get this same alert again for ${cooldownH} hours, even if the problem continues.${dash}`,
].join('\n');

return [{ json: { payload, run_status: runStatus, has_alerts: alerts.length > 0, email_subject: subject, email_body: body } }];
