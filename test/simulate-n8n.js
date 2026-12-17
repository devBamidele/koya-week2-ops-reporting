// Runs the workflow's Code nodes in order, outside n8n, with a fake $() and the local data.
// Scenarios: node test/simulate-n8n.js [normal|airtable-down|all-cached|custom|bad-custom|no-login|unchanged|format-change|api-paging|bad-values]
const fs = require('fs');
const wf = JSON.parse(fs.readFileSync('workflows/ops-reporting.json', 'utf8'));
const codeOf = (n) => wf.nodes.find((x) => x.name === n).parameters.jsCode;
const scenario = process.argv[2] || 'normal';

const csv = (f) => { const [h, ...rows] = fs.readFileSync(f, 'utf8').replace(/^﻿/, '').trim().split(/\r?\n/).map((l) => l.split(',')); return rows.map((r) => Object.fromEntries(h.map((k, i) => [k, r[i] ?? '']))); };
const settingsNode = wf.nodes.find((x) => x.name === 'Settings').parameters.assignments.assignments;
const S = Object.fromEntries(settingsNode.map((a) => [a.name, a.value]));
Object.assign(S, { trigger: 'manual', custom_start: '', custom_end: '' });
if (scenario === 'custom') Object.assign(S, { trigger: 'custom', custom_start: '2026-03-01', custom_end: '2026-04-15', viewer_ok: true });
if (scenario === 'no-login') Object.assign(S, { trigger: 'refresh', viewer_ok: false });
if (scenario === 'bad-custom') Object.assign(S, { trigger: 'custom', custom_start: '2026-02-30', custom_end: '2026-04-15', viewer_ok: true });

const stored = JSON.parse(fs.readFileSync('test/stored-projects.json', 'utf8'));
const out = {}; // node name -> items
// 'unchanged': the previous run (scenario normal) already saw exactly this data
const prevStatus = scenario === 'unchanged' ? JSON.parse(fs.readFileSync('test/payload-normal.json', 'utf8')).p.source_status : null;
out['Settings'] = [{ json: S }];
out['Get Run Context'] = [{ json: { last_good_run: { source_status: prevStatus || { sales: { rows: 148 }, projects: { rows: 74 }, people: { rows: 92 } } },
  stored: { sales: [], projects: stored, people: [] }, stored_as_of: { projects: '2026-12-14T06:00:00Z' }, custom_reports_last_hour: 0, alert_log: {} } }];
out['Get Sales Rows'] = csv('test-data/sales.csv').map((r, i) => ({ json: { row_number: i + 2, ...r } }));
// Someone reformats the sheet's date column to DD/MM/YYYY
if (scenario === 'format-change') out['Get Sales Rows'].forEach((it) => { const d = it.json.date; if (/^\d{4}-\d{2}-\d{2}$/.test(d)) it.json.date = `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`; });
// Typos that parse fine but are wrong
if (scenario === 'bad-values') {
  const s = out['Get Sales Rows'];
  const won = s.find((it) => it.json.status === 'Closed Won' && it.json.date >= '2026-06-01');
  won.json.deal_amount = String(Number(won.json.deal_amount) * 100);      // extra zeros
  s.find((it) => it.json.date >= '2026-06-10').json.date = '2026-08-14';  // dated after the report date
}
// Airtable leaves empty fields out of a record
out['Get Projects'] = scenario === 'airtable-down'
  ? [{ json: { error: { message: 'The service is receiving too many requests' } } }]
  : csv('test-data/projects.csv').map((r) => ({ json: { id: 'rec' + r.project_id, createdTime: '2026-01-01', ...Object.fromEntries(Object.entries(r).filter(([, v]) => v !== '')) } }));
out['Get People'] = [{ json: JSON.parse(fs.readFileSync('test-data/people.json', 'utf8')) }];
// The API starts paging: 50 records sent, 92 exist
if (scenario === 'api-paging') out['Get People'][0].json.records = out['Get People'][0].json.records.slice(0, 50);
if (scenario === 'bad-values') {
  const recs = out['Get People'][0].json.records;
  const p = recs.find((r) => r.start_date && !r.offer_accepted_date) || recs.find((r) => r.start_date);
  p.offer_accepted_date = ''; p.start_date = '2024-06-01';               // started before applying
}
if (scenario === 'bad-values') {
  const pr = out['Get Projects'].find((it) => it.json.actual_cost && it.json.completed_date >= '2026-04-01');
  pr.json.actual_cost = '-' + pr.json.actual_cost;                         // negative cost
}

function run(name, input) {
  const $ = (n) => { if (!out[n]) throw new Error(`Referenced node "${n}" is unexecuted`); return { all: () => out[n], first: () => out[n][0] }; };
  const $input = { all: () => input || [] };
  const fn = new Function('$', '$input', codeOf(name));
  out[name] = fn($, $input);
  return out[name];
}

const v = run('Validate Request');
console.log('Validate Request →', JSON.stringify(v[0].json));
if (!v[0].json.ok) process.exit(0);
const reps = run('Build Reports');
console.log('Build Reports →', reps.length, 'periods:', reps.map((r) => `${r.json.period_key} (${r.json.report.warnings.length} warnings, fp ${r.json.fingerprint})`).join(', '));
console.log('  source status:', JSON.stringify(reps[0].json.run.source_status));
console.log('  record issues:', reps[0].json.run.record_issues.length);
if (['bad-values', 'format-change', 'api-paging'].includes(scenario)) {
  reps.forEach((r) => r.json.report.warnings.filter((w) => ['suspicious_value', 'source_unavailable'].includes(w.issue_type))
    .forEach((w) => console.log(`  [${r.json.period_key}] ${w.issue_type}: ${w.detail}`)));
  reps[0].json.run.record_issues.filter((i) => ['suspicious_value', 'date_order'].includes(i.issue_type))
    .forEach((i) => console.log(`  record ${i.record_id}: ${i.detail}`));
}
out['Find Cached Insights'] = scenario === 'all-cached'
  ? reps.map((r) => ({ json: { fingerprint: r.json.fingerprint, content: {} } }))
  : [{ json: {} }];
let picked = run('Pick New Periods');
if (!picked.length) picked = out['Pick New Periods'] = [{ json: {} }]; // alwaysOutputData
console.log('Pick New Periods →', picked.map((p) => p.json.period_key || '(none: all cached)').join(', '));

if (picked[0].json.prompt) {
  // Stand-in for Claude: one honest answer, one that invents a figure
  const llm = picked.map((p, i) => ({ pairedItem: { item: i }, json: i === 1
    ? { output: { executive_summary: 'Revenue jumped 40% to 500,000.', risks: [], no_risks_reason: 'none', actions: [], data_quality_warnings: [], department_notes: { sales: '', projects: '', people: '' } } }
    : { output: { executive_summary: 'Win rate held at 60%.', risks: [{ title: 'Overdue projects', department: 'projects', severity: 'high', explanation: 'Twelve open projects are overdue.', evidence: [{ metric: 'projects.open_projects_overdue', value: 12 }] }], no_risks_reason: null, actions: [{ action: 'Review overdue work', owner: 'Delivery leads', addresses: 'Overdue projects' }], data_quality_warnings: [], department_notes: { sales: 'Stable.', projects: 'Overdue work.', people: 'Growing.' } } } }));
  const chk = run('Check Insights', llm);
  console.log('Check Insights →', chk.map((c) => `${c.json.period_key}: ${c.json.status}`).join(', '));
}
const col = run('Collect Results');
const p = col[0].json.payload;
console.log('Collect Results → run status:', col[0].json.run_status, '| insights to save:', p.insights.length,
  '| reports:', p.reports.map((r) => `${r.period_key}=${r.insight_status}`).join(', '),
  '| records saved:', Object.fromEntries(Object.entries(p.records).map(([k, v]) => [k, Array.isArray(v) ? v.length : v === 'unchanged' ? 'unchanged' : 'kept old copy'])));
console.log('  alerts:', p.alerts_sent.map((a) => a.alert_key).join(', ') || 'none');
console.log('  payload size:', Math.round(JSON.stringify({ p }).length / 1024), 'KB');
fs.writeFileSync(`test/payload-${scenario}.json`, JSON.stringify({ p }));
if (process.env.EMAIL_OUT) fs.writeFileSync(process.env.EMAIL_OUT, col[0].json.email_html || '');
