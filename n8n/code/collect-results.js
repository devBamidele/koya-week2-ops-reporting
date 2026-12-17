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
    ? 'Check the People Ops API is up. The next run retries on its own.'
    : `Check ${SOURCE[name].where} still exists and its ID in Settings is right.`;
  if (/returned no rows/.test(r)) return `Check ${SOURCE[name].where} still holds its data.`;
  if (/missing expected column/.test(r)) return 'A column was renamed or removed. Put the original name back.';
  if (/down from/.test(r)) return 'Many rows disappeared. Check they were not deleted by mistake.';
  if (/format may have changed/.test(r)) return 'Dates must be YYYY-MM-DD. Check the date and ID columns.';
  if (/splitting results into pages/.test(r)) return 'The API now pages its results. The workflow needs a small update.';
  return 'Open the latest run in n8n (Executions) for details.';
}

const candidates = failed.map(([name, st]) => ({
  alert_key: `source_down:${name}`,
  detail: `${SOURCE[name].name} ${st.reason}`,
  title: `${SOURCE[name].name} could not be updated`,
  happened: `${SOURCE[name].name} ${st.reason}.`,
  sees: st.used_fallback
    ? `The last good copy, from ${when(ctx.stored_as_of && ctx.stored_as_of[name])}.`
    : 'No figures for this area, with a notice explaining why.',
  todo: sourceAdvice(name, st.reason),
}));
const unavailable = reports.filter((r) => r.insight_status === 'unavailable').map((r) => PERIOD[r.period_key] || r.period_key);
if (unavailable.length) candidates.push({
  alert_key: 'claude_unavailable',
  detail: `Claude could not write insights for ${unavailable.join(', ')}`,
  title: `The written summary could not be produced (${list(unavailable)})`,
  happened: 'Claude did not return a usable summary. All figures were still calculated and saved.',
  sees: 'All figures as normal, without the written summary.',
  todo: 'Check the Anthropic credit and API key. The next run retries on its own.',
});
const unverified = reports.filter((r) => r.insight_status === 'unverified').map((r) => PERIOD[r.period_key] || r.period_key);
if (unverified.length) candidates.push({
  alert_key: 'insights_unverified',
  detail: `Claude quoted numbers that did not match for ${unverified.join(', ')}`,
  title: `The written summary is marked "unverified" (${list(unverified)})`,
  happened: 'The automatic check could not match one or more figures in Claude\'s summary to the calculated data.',
  sees: 'All figures as normal. The summary is labelled "unverified".',
  todo: 'Nothing urgent. If it keeps happening, check the latest run in n8n.',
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

// Same content as an HTML email in the dashboard's look (inline styles only: email apps drop <style> blocks and web fonts)
const esc = (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const F = "font-family:'Public Sans',Arial,Helvetica,sans-serif;";
const tone = runStatus === 'failed' ? { label: 'NOT UPDATED', bg: '#B5126F' } : { label: 'NEEDS ATTENTION', bg: '#B5126F' };
const row = (k, v) => `<tr><td style="${F}padding:12px 0 0;"><div style="font-size:11px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#46566A;">${k}</div><div style="font-size:15px;line-height:1.5;color:#14202B;padding-top:2px;">${esc(v)}</div></td></tr>`;
const blocks = alerts.map((a, i) => `
  <tr><td style="padding:0 24px 20px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-left:4px solid #B5126F;background:#FFFFFF;border-top:1px solid #C5D1D9;border-right:1px solid #C5D1D9;border-bottom:1px solid #C5D1D9;">
      <tr><td style="padding:18px 22px 20px;">
        <div style="${F}font-size:18px;font-weight:700;color:#14202B;line-height:1.3;">${alerts.length > 1 ? `${i + 1}. ` : ''}${esc(a.title)}</div>
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
          ${row('Dashboard shows', a.sees)}${row('What to do', a.todo)}
        </table>
      </td></tr>
    </table>
  </td></tr>`).join('');
const button = String(S.dashboard_url || '').startsWith('http')
  ? `<tr><td style="padding:4px 32px 28px;"><a href="${esc(S.dashboard_url)}" style="${F}display:inline-block;background:#14202B;color:#FFFFFF;text-decoration:none;font-size:15px;font-weight:700;padding:12px 22px;">Open the dashboard</a></td></tr>` : '';
const html = `<!DOCTYPE html><html><body style="margin:0;padding:0;background:#EEF2F0;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#EEF2F0;"><tr><td align="center" style="padding:24px 12px;">
<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background:#FAFBF8;border:1px solid #C5D1D9;">
  <tr><td style="background:#14202B;padding:20px 32px;">
    <div style="${F}font-size:12px;font-weight:700;letter-spacing:.12em;color:#D6E6EE;">KOYA TALENT · OPERATIONS BULLETIN</div>
  </td></tr>
  <tr><td style="background:#D6E6EE;padding:22px 32px;">
    <span style="${F}display:inline-block;background:${tone.bg};color:#FFFFFF;font-size:11px;font-weight:700;letter-spacing:.1em;padding:4px 8px;">${tone.label}</span>
    <div style="${F}font-size:22px;font-weight:700;color:#14202B;line-height:1.3;padding-top:10px;">${runStatus === 'failed' ? 'The bulletin was not updated.' : 'Updated, but something needs attention.'}</div>
    <div style="${F}font-size:14px;color:#46566A;padding-top:6px;">Update: ${esc(when(run.started_at))} · ${esc(TRIGGER[run.trigger] || run.trigger)}</div>
  </td></tr>
  <tr><td style="height:24px;line-height:24px;">&nbsp;</td></tr>
  ${blocks}
  ${button}
  <tr><td style="${F}padding:16px 32px 24px;border-top:1px solid #C5D1D9;font-size:13px;line-height:1.5;color:#46566A;">No repeat of this alert for ${cooldownH} hours.</td></tr>
</table></td></tr></table></body></html>`;

return [{ json: { payload, run_status: runStatus, has_alerts: alerts.length > 0, email_subject: subject, email_body: body, email_html: html } }];
