// Koya Week 2 – reporting engine
// Plain JavaScript, no dependencies. The same code runs locally (node) for testing
// and is pasted into n8n Code nodes. All rules are written up in NOTES.md "Agreed rules".
//
// Dates are handled as 'YYYY-MM-DD' strings and whole day numbers (no time zones).

const DEFAULTS = {
  referenceDate: '2026-06-30', // report is run "as if" on this date (data ends June 2026)
  dataStart: '2025-01-01',     // earliest date the sources cover
  minSample: 5,                // a rate/average based on fewer items than this is flagged "small sample"
  outlierFactor: 10,           // an amount more than this many times the usual (median) value is flagged
  maxUnusableRatio: 0.2,       // if more than this share of a source's rows has no usable ID or date, the source is treated as down
};

const SALES_STATUSES = ['Qualified', 'Proposal Sent', 'Closed Won', 'Closed Lost'];
const PROJECT_STATUSES = ['In Progress', 'Blocked', 'Completed'];
const PEOPLE_STATUSES = ['Active', 'Exited', 'Candidate'];

// ───────────────────────────── small helpers ─────────────────────────────

const DAY_MS = 86400000;
const dayNum = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / DAY_MS;
const isoFromDay = (n) => new Date(n * DAY_MS).toISOString().slice(0, 10);
const addDays = (iso, n) => isoFromDay(dayNum(iso) + n);
const daysBetween = (a, b) => dayNum(b) - dayNum(a); // b - a
const inRange = (iso, p) => iso != null && iso >= p.start && iso <= p.end;
const round = (x, dp = 2) => (x == null || !isFinite(x) ? null : Math.round(x * 10 ** dp) / 10 ** dp);
const pct = (num, den) => (den > 0 ? round((num / den) * 100, 1) : null);
const avg = (xs) => (xs.length ? round(xs.reduce((a, b) => a + b, 0) / xs.length, 1) : null);
const sum = (xs) => round(xs.reduce((a, b) => a + b, 0), 2);

/** '1 project has' / '3 projects have' */
function plural(n, one, many) { return `${n} ${n === 1 ? one : many}`; }

function text(v) {
  if (v == null) return null;
  const s = String(v).trim();
  return s === '' ? null : s;
}

// Returns { value: 'YYYY-MM-DD' | null, problem: null | 'blank' | 'invalid' }
function parseDate(v) {
  const s = text(v);
  if (s == null) return { value: null, problem: 'blank' };
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s); // Airtable may add a time part
  if (!m) return { value: null, problem: 'invalid' };
  const iso = `${m[1]}-${m[2]}-${m[3]}`;
  if (isoFromDay(dayNum(iso)) !== iso) return { value: null, problem: 'invalid' }; // e.g. 2026-02-30
  return { value: iso, problem: null };
}

// Returns { value: number | null, problem: null | 'blank' | 'invalid' }
function parseAmount(v) {
  if (typeof v === 'number') return isFinite(v) ? { value: v, problem: null } : { value: null, problem: 'invalid' };
  const s = text(v);
  if (s == null) return { value: null, problem: 'blank' };
  const n = Number(s.replace(/[£$€,\s]/g, ''));
  return isFinite(n) ? { value: n, problem: null } : { value: null, problem: 'invalid' };
}

// Case/space-tolerant match to a known status list ("closed won " -> "Closed Won")
function parseStatus(v, allowed) {
  const s = text(v);
  if (s == null) return { value: null, problem: 'blank' };
  const hit = allowed.find((a) => a.toLowerCase() === s.toLowerCase().replace(/\s+/g, ' '));
  return hit ? { value: hit, problem: null } : { value: s, problem: 'unknown' };
}

// ───────────────────────────── cleaning ─────────────────────────────
// Each clean* returns { records, issues }. Bad rows are KEPT with an issues list;
// they are only left out of the calculations they would break.

function issue(source, record_id, issue_type, field, detail) {
  return { source, record_id, issue_type, field, detail };
}

function dateField(row, key, source, id, out, issues, { required = true } = {}) {
  const d = parseDate(row[key]);
  out[key] = d.value;
  if (d.problem === 'invalid') {
    issues.push(issue(source, id, 'invalid_date', key, `${key} "${text(row[key])}" is not a real date`));
  } else if (d.problem === 'blank' && required) {
    issues.push(issue(source, id, 'blank_date', key, `${key} is blank`));
  }
}

function dedupe(rows, idKey, source, issues) {
  const seen = new Set();
  const kept = [];
  for (const r of rows) {
    const id = text(r[idKey]);
    if (id == null) {
      issues.push(issue(source, null, 'missing_id', idKey, `A ${source} row has no ${idKey} and was skipped: ${JSON.stringify(r)}`));
      continue;
    }
    if (seen.has(id)) {
      issues.push(issue(source, id, 'duplicate_id', idKey, `${idKey} ${id} appears more than once; only the first row is used`));
      continue;
    }
    seen.add(id);
    kept.push(r);
  }
  return kept;
}

// ── Value sanity checks: values that parse fine but look wrong. They stay in the figures, flagged. ──
function suspect(rec, issues, source, id, field, detail) {
  issues.push(issue(source, id, 'suspicious_value', field, detail));
  rec.suspicious = true;
}
function checkAmount(rec, field, source, id, issues) {
  if (rec[field] != null && rec[field] < 0) suspect(rec, issues, source, id, field, `${field} is negative (${rec[field]})`);
}
function checkNotFuture(rec, field, source, id, issues, settings) {
  if (rec[field] && rec[field] > settings.referenceDate) {
    suspect(rec, issues, source, id, field, `${field} ${rec[field]} is after the report date ${settings.referenceDate}`);
  }
}
// After cleaning: flag amounts far above the usual value for that field (e.g. a typo with extra zeros)
function flagOutliers(records, field, source, idKey, issues, settings) {
  const vals = records.map((r) => r[field]).filter((v) => v != null && v > 0).sort((a, b) => a - b);
  if (vals.length < 5) return;
  const median = vals[Math.floor(vals.length / 2)];
  const limit = median * (settings.outlierFactor || DEFAULTS.outlierFactor);
  for (const r of records) {
    if (r[field] != null && r[field] > limit) {
      const d = `${field} ${r[field]} is more than ${settings.outlierFactor || DEFAULTS.outlierFactor} times the usual value (${median}); check for a typo`;
      issues.push(issue(source, r[idKey], 'suspicious_value', field, d));
      r.suspicious = true;
      r.issues = [...(r.issues || []), d];
    }
  }
}

function cleanSales(rows, settings = DEFAULTS) {
  const issues = [];
  const records = dedupe(rows, 'lead_id', 'sales', issues).map((row) => {
    const id = text(row.lead_id);
    const rec = { lead_id: id };
    const before = issues.length;

    const d = parseDate(row.date);
    rec.record_date = d.value;
    if (d.problem === 'invalid') issues.push(issue('sales', id, 'invalid_date', 'date', `date "${text(row.date)}" is not a real date`));
    if (d.problem === 'blank') issues.push(issue('sales', id, 'blank_date', 'date', 'date is blank'));

    const st = parseStatus(row.status, SALES_STATUSES);
    rec.status = st.value;
    if (st.problem === 'blank') issues.push(issue('sales', id, 'missing_status', 'status', 'status is blank'));
    if (st.problem === 'unknown') issues.push(issue('sales', id, 'unknown_status', 'status', `status "${st.value}" is not a known sales status`));

    const amt = parseAmount(row.deal_amount);
    rec.deal_amount = amt.value;
    if (amt.problem) issues.push(issue('sales', id, 'missing_amount', 'deal_amount', `deal_amount is ${amt.problem}`));

    const spend = parseAmount(row.marketing_spend);
    rec.marketing_spend = spend.value;
    if (spend.problem) issues.push(issue('sales', id, 'missing_amount', 'marketing_spend', `marketing_spend is ${spend.problem}`));

    rec.lead_source = text(row.lead_source);
    if (rec.lead_source == null) issues.push(issue('sales', id, 'missing_field', 'lead_source', 'lead_source is blank'));

    checkAmount(rec, 'deal_amount', 'sales', id, issues);
    checkAmount(rec, 'marketing_spend', 'sales', id, issues);
    checkNotFuture(rec, 'record_date', 'sales', id, issues, settings);

    rec.issues = issues.slice(before).map((i) => i.detail);
    rec.raw = row;
    return rec;
  });
  flagOutliers(records, 'deal_amount', 'sales', 'lead_id', issues, settings);
  return { records, issues };
}

function cleanProjects(rows, settings = DEFAULTS) {
  const issues = [];
  const records = dedupe(rows, 'project_id', 'projects', issues).map((row) => {
    const id = text(row.project_id);
    const rec = { project_id: id, project_name: text(row.project_name), team: text(row.team), owner: text(row.owner) };
    const before = issues.length;

    const st = parseStatus(row.status, PROJECT_STATUSES);
    rec.status = st.value;
    if (st.problem === 'blank') issues.push(issue('projects', id, 'missing_status', 'status', 'status is blank'));
    if (st.problem === 'unknown') issues.push(issue('projects', id, 'unknown_status', 'status', `status "${st.value}" is not a known project status`));

    dateField(row, 'kickoff_date', 'projects', id, rec, issues);
    dateField(row, 'due_date', 'projects', id, rec, issues);
    // completed_date is only expected once a project is Completed
    dateField(row, 'completed_date', 'projects', id, rec, issues, { required: rec.status === 'Completed' });

    const bud = parseAmount(row.budgeted_cost);
    rec.budgeted_cost = bud.value;
    if (bud.problem) issues.push(issue('projects', id, 'missing_cost', 'budgeted_cost', `budgeted_cost is ${bud.problem}`));
    const act = parseAmount(row.actual_cost);
    rec.actual_cost = act.value;
    if (act.problem && rec.status === 'Completed') issues.push(issue('projects', id, 'missing_cost', 'actual_cost', `actual_cost is ${act.problem} on a completed project`));

    if (rec.team == null) issues.push(issue('projects', id, 'missing_field', 'team', 'team is blank'));
    if (rec.completed_date && rec.status && rec.status !== 'Completed') {
      issues.push(issue('projects', id, 'status_mismatch', 'status', `has a completed_date but status is "${rec.status}"`));
    }
    if (rec.completed_date && rec.kickoff_date && rec.completed_date < rec.kickoff_date) {
      issues.push(issue('projects', id, 'date_order', 'completed_date', 'completed_date is before kickoff_date'));
    }
    if (rec.due_date && rec.kickoff_date && rec.due_date < rec.kickoff_date) {
      suspect(rec, issues, 'projects', id, 'due_date', 'due_date is before kickoff_date');
    }
    checkAmount(rec, 'budgeted_cost', 'projects', id, issues);
    checkAmount(rec, 'actual_cost', 'projects', id, issues);
    checkNotFuture(rec, 'kickoff_date', 'projects', id, issues, settings);
    checkNotFuture(rec, 'completed_date', 'projects', id, issues, settings);

    rec.issues = issues.slice(before).map((i) => i.detail);
    rec.raw = row;
    return rec;
  });
  flagOutliers(records, 'budgeted_cost', 'projects', 'project_id', issues, settings);
  flagOutliers(records, 'actual_cost', 'projects', 'project_id', issues, settings);
  return { records, issues };
}

function cleanPeople(rows, settings = DEFAULTS) {
  const issues = [];
  const records = dedupe(rows, 'employee_id', 'people', issues).map((row) => {
    const id = text(row.employee_id);
    const rec = { employee_id: id, department: text(row.department), role: text(row.role) };
    const before = issues.length;

    const st = parseStatus(row.status, PEOPLE_STATUSES);
    rec.status = st.value;
    if (st.problem === 'blank') issues.push(issue('people', id, 'missing_status', 'status', 'status is blank (headcount uses dates, so this person is still counted correctly)'));
    if (st.problem === 'unknown') issues.push(issue('people', id, 'unknown_status', 'status', `status "${st.value}" is not a known People Ops status`));

    dateField(row, 'application_date', 'people', id, rec, issues);
    // These are legitimately blank until they happen (a Candidate has no start date)
    dateField(row, 'offer_accepted_date', 'people', id, rec, issues, { required: false });
    dateField(row, 'start_date', 'people', id, rec, issues, { required: rec.status === 'Active' || rec.status === 'Exited' });
    dateField(row, 'exit_date', 'people', id, rec, issues, { required: rec.status === 'Exited' });

    if (rec.department == null) issues.push(issue('people', id, 'missing_field', 'department', 'department is blank'));
    const order = [['application_date', 'offer_accepted_date'], ['offer_accepted_date', 'start_date'], ['start_date', 'exit_date']];
    for (const [a, b] of order) {
      if (rec[a] && rec[b] && rec[b] < rec[a]) issues.push(issue('people', id, 'date_order', b, `${b} is before ${a}`));
    }
    // With no offer date the pair above is skipped, so check start against application directly
    if (!rec.offer_accepted_date && rec.application_date && rec.start_date && rec.start_date < rec.application_date) {
      issues.push(issue('people', id, 'date_order', 'start_date', 'start_date is before application_date'));
    }
    // Offer, start and exit dates may legitimately be in the future (planned hires, notice periods);
    // the planned-hire case is already reported above. An application cannot be.
    checkNotFuture(rec, 'application_date', 'people', id, issues, settings);
    if (rec.status === 'Active' && rec.start_date && rec.start_date > settings.referenceDate) {
      issues.push(issue('people', id, 'status_mismatch', 'status', `marked Active but start_date ${rec.start_date} is after the report date ${settings.referenceDate}; counted as not yet started`));
    }
    if (rec.status === 'Exited' && !rec.exit_date) {
      issues.push(issue('people', id, 'status_mismatch', 'exit_date', 'marked Exited but has no exit_date; cannot be counted as an exit'));
    }

    rec.issues = issues.slice(before).map((i) => i.detail);
    rec.raw = row;
    return rec;
  });
  return { records, issues };
}

// Share of raw rows that cannot be used at all (no ID, duplicate, or no usable primary date).
// A high share usually means the source's format changed, so the caller treats the source as down.
const PRIMARY_DATE = { sales: 'record_date', projects: 'kickoff_date', people: 'application_date' };
function unusableShare(source, rawCount, records) {
  if (!rawCount) return { share: 0, count: 0 };
  const noDate = records.filter((r) => !r[PRIMARY_DATE[source]]).length;
  const count = (rawCount - records.length) + noDate;
  return { share: count / rawCount, count };
}

// ───────────────────────────── periods ─────────────────────────────

// Builds the reporting period and its comparison period.
// key: 'last_30' | 'last_90' | 'ytd' | 'custom' (custom needs start & end)
function buildPeriod(key, settings = DEFAULTS, custom = {}) {
  const ref = settings.referenceDate;
  let start, end = ref, label;
  if (key === 'last_30') { start = addDays(ref, -30); label = 'Last 30 days'; }
  else if (key === 'last_90') { start = isoFromDay(Date.UTC(+ref.slice(0, 4), +ref.slice(5, 7) - 3, 1) / DAY_MS); label = 'Last 90 days'; } // the guide's 1 Apr–30 Jun: three calendar months
  else if (key === 'ytd') { start = `${ref.slice(0, 4)}-01-01`; label = 'Year to date'; }
  else if (key === 'custom') {
    const s = parseDate(custom.start), e = parseDate(custom.end);
    if (s.problem || e.problem) throw new Error('Custom range needs real start and end dates (YYYY-MM-DD).');
    start = s.value; end = e.value; label = 'Custom range';
    if (start > end) throw new Error('Custom range start is after its end.');
    if (start < settings.dataStart || end > ref) throw new Error(`Custom range must fall between ${settings.dataStart} and ${ref}.`);
  } else throw new Error(`Unknown period "${key}".`);

  const length = daysBetween(start, end) + 1;
  let compare;
  if (key === 'ytd') {
    // Year to date is compared with the same dates last year
    compare = { start: `${+start.slice(0, 4) - 1}${start.slice(4)}`, end: `${+end.slice(0, 4) - 1}${end.slice(4)}`, basis: 'same dates last year' };
  } else if (key === 'last_90') {
    // Calendar-month window, so compare with the three calendar months before it
    compare = { start: isoFromDay(Date.UTC(+start.slice(0, 4), +start.slice(5, 7) - 4, 1) / DAY_MS), end: addDays(start, -1), basis: 'previous three calendar months' };
  } else {
    const cEnd = addDays(start, -1);
    compare = { start: addDays(cEnd, -(length - 1)), end: cEnd, basis: `previous ${length} days` };
  }
  compare.partial = compare.start <= settings.dataStart; // comparison starts where the data begins (or earlier)
  return { key, label, start, end, days: length, compare };
}

// ───────────────────────────── metrics ─────────────────────────────

function monthlySpend(salesRecords, issues) {
  // marketing_spend is the MONTH's figure repeated on every row of that month.
  // Take one value per month (the most common, in case rows disagree).
  const byMonth = {};
  for (const r of salesRecords) {
    if (!r.record_date || r.marketing_spend == null) continue;
    const m = r.record_date.slice(0, 7);
    (byMonth[m] = byMonth[m] || {})[r.marketing_spend] = (byMonth[m][r.marketing_spend] || 0) + 1;
  }
  const out = {};
  for (const [m, counts] of Object.entries(byMonth)) {
    const vals = Object.entries(counts).sort((a, b) => b[1] - a[1]);
    out[m] = Number(vals[0][0]);
    if (vals.length > 1 && issues) {
      issues.push(issue('sales', null, 'inconsistent_value', 'marketing_spend',
        `${m} rows disagree on marketing_spend (${vals.map((v) => v[0]).join(', ')}); used ${vals[0][0]}`));
    }
  }
  return out;
}

function spendForPeriod(spendByMonth, p) {
  let total = 0;
  const missingMonths = [];
  let m = p.start.slice(0, 7);
  while (m <= p.end.slice(0, 7)) {
    const first = `${m}-01`;
    const nextFirst = isoFromDay(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 1) / DAY_MS);
    const daysInMonth = daysBetween(first, nextFirst);
    const from = p.start > first ? p.start : first;
    const to = p.end < addDays(nextFirst, -1) ? p.end : addDays(nextFirst, -1);
    const overlap = daysBetween(from, to) + 1;
    if (spendByMonth[m] == null) missingMonths.push(m);
    else total += spendByMonth[m] * (overlap / daysInMonth);
    m = nextFirst.slice(0, 7);
  }
  return { total: round(total, 2), missingMonths };
}

function salesMetrics(records, p, spendByMonth) {
  const warn = [];
  const inP = records.filter((r) => inRange(r.record_date, p));
  const won = inP.filter((r) => r.status === 'Closed Won');
  const lost = inP.filter((r) => r.status === 'Closed Lost');
  const open = inP.filter((r) => r.status === 'Qualified' || r.status === 'Proposal Sent');

  const wonNoAmt = won.filter((r) => r.deal_amount == null);
  const openNoAmt = open.filter((r) => r.deal_amount == null);
  if (wonNoAmt.length) warn.push({ issue_type: 'skipped_from_metric', affects: 'revenue_won', record_ids: wonNoAmt.map((r) => r.lead_id), detail: `${plural(wonNoAmt.length, 'Closed Won deal has', 'Closed Won deals have')} no amount, so revenue won may be understated` });
  if (openNoAmt.length) warn.push({ issue_type: 'skipped_from_metric', affects: 'pipeline_value', record_ids: openNoAmt.map((r) => r.lead_id), detail: `${plural(openNoAmt.length, 'open deal has', 'open deals have')} no amount, so pipeline value may be understated` });
  const noStatus = inP.filter((r) => r.status == null || !SALES_STATUSES.includes(r.status));
  if (noStatus.length) warn.push({ issue_type: 'missing_status', affects: 'closed_won_deals, closed_lost_deals, win_rate, pipeline_value', record_ids: noStatus.map((r) => r.lead_id), detail: `${plural(noStatus.length, 'lead has', 'leads have')} no usable status: counted as leads but not as won, lost or open` });
  const noSource = won.filter((r) => r.lead_source == null);
  if (noSource.length) warn.push({ issue_type: 'missing_field', affects: 'revenue_by_lead_source', record_ids: noSource.map((r) => r.lead_id), detail: `${plural(noSource.length, 'won deal has', 'won deals have')} no lead source and ${noSource.length === 1 ? 'is' : 'are'} shown as "Unknown"` });

  // Open deals dated before the period never fall inside it, so period pipeline value cannot show them
  const olderOpen = records.filter((r) => r.record_date && r.record_date < p.start && (r.status === 'Qualified' || r.status === 'Proposal Sent'));
  if (olderOpen.length) {
    const val = sum(olderOpen.filter((r) => r.deal_amount != null).map((r) => r.deal_amount));
    warn.push({ issue_type: 'outside_period', affects: 'pipeline_value', record_ids: [], detail: `${plural(olderOpen.length, 'open deal is', 'open deals are')} dated before this period (worth ${Math.round(val).toLocaleString('en-US')}) and ${olderOpen.length === 1 ? 'is' : 'are'} not in its pipeline value. Check whether ${olderOpen.length === 1 ? 'it is' : 'they are'} still live or should be closed` });
  }

  const spend = spendForPeriod(spendByMonth, p);
  if (spend.missingMonths.length) warn.push({ issue_type: 'missing_amount', affects: 'marketing_spend, cost_per_lead', record_ids: [], detail: `No marketing spend recorded for ${spend.missingMonths.join(', ')}; spend may be understated` });

  const revenueBySource = {};
  const wonBySource = {};
  const leadsBySource = {};
  for (const r of inP) { const s = r.lead_source || 'Unknown'; leadsBySource[s] = (leadsBySource[s] || 0) + 1; }
  for (const r of won) {
    const s = r.lead_source || 'Unknown';
    wonBySource[s] = (wonBySource[s] || 0) + 1;
    if (r.deal_amount != null) revenueBySource[s] = round((revenueBySource[s] || 0) + r.deal_amount, 2);
  }

  const totalLeads = inP.length;
  const revenue = sum(won.filter((r) => r.deal_amount != null).map((r) => r.deal_amount));
  const metrics = {
    total_leads: totalLeads,
    closed_won_deals: won.length,
    closed_lost_deals: lost.length,
    open_deals: open.length,
    pipeline_value: sum(open.filter((r) => r.deal_amount != null).map((r) => r.deal_amount)),
    revenue_won: revenue,
    win_rate_pct: pct(won.length, won.length + lost.length),
    marketing_spend: spend.total,
    cost_per_lead: totalLeads ? round(spend.total / totalLeads, 2) : null,
    revenue_per_unit_of_spend: spend.total ? round(revenue / spend.total, 2) : null,
    revenue_by_lead_source: revenueBySource,
    won_deals_by_lead_source: wonBySource,
    leads_by_lead_source: leadsBySource,
    _samples: { win_rate_pct: won.length + lost.length },
  };
  if (metrics.win_rate_pct == null && totalLeads) warn.push({ issue_type: 'skipped_from_metric', affects: 'win_rate', record_ids: [], detail: 'No deals were closed (won or lost) in this period, so win rate cannot be calculated' });
  if (!totalLeads) warn.push({ issue_type: 'no_records', affects: 'all sales metrics', record_ids: [], detail: 'No sales records fall in this period' });
  return { metrics, warnings: warn };
}

function projectMetrics(records, p) {
  const warn = [];
  const valid = records.filter((r) => r.kickoff_date);
  const noKick = records.filter((r) => !r.kickoff_date);
  if (noKick.length) warn.push({ issue_type: 'skipped_from_metric', affects: 'active_projects, delivery_load_by_team', record_ids: noKick.map((r) => r.project_id), detail: `${plural(noKick.length, 'project has', 'projects have')} no usable kickoff date and cannot be placed in any period` });

  const completedNoDate = valid.filter((r) => r.status === 'Completed' && !r.completed_date);
  if (completedNoDate.length) warn.push({ issue_type: 'blank_date', affects: 'completed_projects, active_projects', record_ids: completedNoDate.map((r) => r.project_id), detail: `${plural(completedNoDate.length, 'project is', 'projects are')} Completed but ${completedNoDate.length === 1 ? 'has' : 'have'} no completed date, so ${completedNoDate.length === 1 ? 'it is' : 'they are'} left out of completed and active counts` });

  // Active = kicked off by period end AND (still open, or completed on/after period start)
  const active = valid.filter((r) => r.kickoff_date <= p.end && !(r.status === 'Completed' && !r.completed_date) && (!r.completed_date || r.completed_date >= p.start));
  const completed = valid.filter((r) => inRange(r.completed_date, p));
  const blocked = valid.filter((r) => r.status === 'Blocked' && r.kickoff_date <= p.end);
  const openAtEnd = valid.filter((r) => (r.status === 'In Progress' || r.status === 'Blocked') && r.kickoff_date <= p.end);
  const overdueOpen = openAtEnd.filter((r) => r.due_date && r.due_date < p.end);

  const withDue = completed.filter((r) => r.due_date);
  const noDue = completed.filter((r) => !r.due_date);
  if (noDue.length) warn.push({ issue_type: 'blank_date', affects: 'on_time_completion_rate, average_delay_days', record_ids: noDue.map((r) => r.project_id), detail: `${plural(noDue.length, 'completed project has', 'completed projects have')} no due date and ${noDue.length === 1 ? 'is' : 'are'} left out of on-time and delay figures` });
  const late = withDue.filter((r) => r.completed_date > r.due_date);

  const withCosts = completed.filter((r) => r.actual_cost != null && r.budgeted_cost != null);
  const noCost = completed.filter((r) => r.actual_cost == null || r.budgeted_cost == null);
  if (noCost.length) warn.push({ issue_type: 'missing_cost', affects: 'budget_variance, over_budget_projects', record_ids: noCost.map((r) => r.project_id), detail: `${plural(noCost.length, 'completed project is', 'completed projects are')} missing a cost and ${noCost.length === 1 ? 'is' : 'are'} left out of budget figures` });
  const over = withCosts.filter((r) => r.actual_cost > r.budgeted_cost);
  const budgetTotal = sum(withCosts.map((r) => r.budgeted_cost));
  const variance = sum(withCosts.map((r) => r.actual_cost - r.budgeted_cost));

  const byTeam = {};
  const t = (r) => (byTeam[r.team || 'Unknown'] = byTeam[r.team || 'Unknown'] || { active: 0, completed: 0, blocked_now: 0, late: 0, over_budget: 0, budget_variance: 0 });
  active.forEach((r) => t(r).active++);
  completed.forEach((r) => t(r).completed++);
  blocked.forEach((r) => t(r).blocked_now++);
  late.forEach((r) => t(r).late++);
  over.forEach((r) => t(r).over_budget++);
  withCosts.forEach((r) => (t(r).budget_variance = round(t(r).budget_variance + r.actual_cost - r.budgeted_cost, 2)));

  const oldest = overdueOpen.slice().sort((a, b) => (a.due_date < b.due_date ? -1 : 1))[0];
  const metrics = {
    active_projects: active.length,
    completed_projects: completed.length,
    blocked_projects_now: blocked.length,
    on_time_completion_rate_pct: pct(withDue.length - late.length, withDue.length),
    late_completed_projects: late.length,
    average_delay_days: avg(late.map((r) => daysBetween(r.due_date, r.completed_date))),
    budget_variance: variance,
    budget_variance_pct: budgetTotal ? round((variance / budgetTotal) * 100, 1) : null,
    over_budget_projects: over.length,
    open_projects_overdue: overdueOpen.length,
    oldest_overdue_project: oldest ? { project_id: oldest.project_id, team: oldest.team, status: oldest.status, days_overdue: daysBetween(oldest.due_date, p.end) } : null,
    delivery_load_by_team: byTeam,
    _samples: { on_time_completion_rate_pct: withDue.length, average_delay_days: late.length, budget_variance_pct: withCosts.length },
  };
  if (!completed.length && !active.length) warn.push({ issue_type: 'no_records', affects: 'all project metrics', record_ids: [], detail: 'No projects were active or completed in this period' });
  return { metrics, warnings: warn };
}

function headcountOn(records, day) {
  return records.filter((r) => r.start_date && r.start_date <= day && (!r.exit_date || r.exit_date > day));
}

function peopleMetrics(records, p, referenceDate = p.end) {
  const warn = [];
  const apps = records.filter((r) => inRange(r.application_date, p));
  const offers = records.filter((r) => inRange(r.offer_accepted_date, p));
  const hires = records.filter((r) => inRange(r.start_date, p));
  const exits = records.filter((r) => inRange(r.exit_date, p));
  const hcEnd = headcountOn(records, p.end);
  const hcStart = headcountOn(records, addDays(p.start, -1)); // headcount as the period begins

  const hireTimes = hires.filter((r) => r.application_date).map((r) => daysBetween(r.application_date, r.start_date));
  const offerTimes = offers.filter((r) => r.application_date).map((r) => daysBetween(r.application_date, r.offer_accepted_date));

  const by = (rows) => rows.reduce((acc, r) => ((acc[r.department || 'Unknown'] = (acc[r.department || 'Unknown'] || 0) + 1), acc), {});
  const departments = [...new Set(records.map((r) => r.department).filter(Boolean))].sort();
  const quiet = departments.filter((d) => ![...apps, ...offers, ...hires, ...exits].some((r) => r.department === d));
  if (quiet.length) warn.push({ issue_type: 'no_records', affects: 'applications, new_hires, exits by department', record_ids: [], detail: `No People Ops activity (applications, offers, starts or exits) for ${quiet.join(', ')} in this period` });

  const noStatus = records.filter((r) => r.status == null && (inRange(r.start_date, p) || inRange(r.application_date, p)));
  if (noStatus.length) warn.push({ issue_type: 'missing_status', affects: 'none (headcount uses dates)', record_ids: noStatus.map((r) => r.employee_id), detail: `${plural(noStatus.length, 'person has', 'people have')} a blank status; they are still counted from their dates` });
  // Status is today's value, so compare it with the report date, not the end of a past period
  const notStarted = records.filter((r) => r.status === 'Active' && r.start_date && r.start_date > referenceDate);
  if (notStarted.length) warn.push({ issue_type: 'status_mismatch', affects: 'active_headcount', record_ids: notStarted.map((r) => r.employee_id), detail: `${plural(notStarted.length, 'person', 'people')} marked Active ${notStarted.length === 1 ? 'has' : 'have'} not started by the report date ${referenceDate}; they are not counted in headcount` });

  const metrics = {
    applications: apps.length,
    offers_accepted: offers.length,
    new_hires: hires.length,
    exits: exits.length,
    active_headcount: hcEnd.length,
    headcount_at_start: hcStart.length,
    net_headcount_change: hcEnd.length - hcStart.length,
    time_to_hire_days: avg(hireTimes),
    offer_acceptance_time_days: avg(offerTimes),
    attrition_rate_pct: pct(exits.length, hcStart.length),
    headcount_by_department: by(hcEnd),
    new_hires_by_department: by(hires),
    exits_by_department: by(exits),
    _samples: { time_to_hire_days: hireTimes.length, offer_acceptance_time_days: offerTimes.length },
  };
  if (!hcStart.length && exits.length) warn.push({ issue_type: 'skipped_from_metric', affects: 'attrition_rate', record_ids: [], detail: 'Headcount at the start of the period is zero, so attrition rate cannot be calculated' });
  return { metrics, warnings: warn };
}

// Metrics that only exist as TODAY's snapshot (no status history in the source), so a
// "previous period" value would be built from today's open projects and always look too low.
// They get no comparison at all, so nobody (Claude included) can report a misleading trend.
const SNAPSHOT_ONLY = new Set(['blocked_projects_now', 'open_projects_overdue']);

// Numeric top-level metrics compared with the previous period (calculated here so Claude never does maths)
function changes(cur, prev) {
  const out = {};
  for (const dept of Object.keys(cur)) {
    out[dept] = {};
    for (const [k, v] of Object.entries(cur[dept])) {
      const pv = prev && prev[dept] ? prev[dept][k] : undefined;
      if (typeof v !== 'number' || typeof pv !== 'number' || SNAPSHOT_ONLY.has(k)) continue;
      out[dept][k] = { current: v, previous: pv, change: round(v - pv, 2), change_pct: pv !== 0 ? round(((v - pv) / Math.abs(pv)) * 100, 1) : null };
    }
  }
  return out;
}

// Runs everything for one period. sources: { sales, projects, people } each = cleaned records or null if unavailable.
function buildReport(periodKey, sources, settings = DEFAULTS, custom = {}) {
  const p = buildPeriod(periodKey, settings, custom);
  const cmp = { start: p.compare.start, end: p.compare.end };
  const spendIssues = [];
  const spendByMonth = sources.sales ? monthlySpend(sources.sales, spendIssues) : {};

  const run = (period) => {
    const res = { metrics: {}, warnings: [] };
    const add = (dept, fn) => {
      if (!sources[dept]) return;
      const r = fn();
      res.metrics[dept] = r.metrics;
      r.warnings.forEach((w) => res.warnings.push({ source: dept, ...w }));
    };
    add('sales', () => salesMetrics(sources.sales, period, spendByMonth));
    add('projects', () => projectMetrics(sources.projects, period));
    add('people', () => peopleMetrics(sources.people, period, settings.referenceDate || DEFAULTS.referenceDate));
    return res;
  };

  const current = run(p);
  const previous = run(cmp);

  // Small samples: a rate based on a handful of items swings wildly and is not a trend
  const minSample = settings.minSample || DEFAULTS.minSample;
  const SAMPLE_LABEL = {
    win_rate_pct: ['Win rate', 'closed deals'], on_time_completion_rate_pct: ['On-time completion rate', 'completed projects with a due date'],
    average_delay_days: ['Average delay', 'late projects'], budget_variance_pct: ['Budget variance %', 'completed projects with costs'],
    time_to_hire_days: ['Time to hire', 'new hires'], offer_acceptance_time_days: ['Offer acceptance time', 'accepted offers'],
  };
  for (const dept of Object.keys(current.metrics)) {
    const cur = current.metrics[dept]._samples || {};
    const prev = (previous.metrics[dept] && previous.metrics[dept]._samples) || {};
    for (const [metric, n] of Object.entries(cur)) {
      const pn = prev[metric];
      const smallNow = n > 0 && n < minSample;
      const smallBefore = n > 0 && pn > 0 && pn < minSample; // 0 before = no comparison is made at all
      if (!smallNow && !smallBefore) continue;
      const [label, unit] = SAMPLE_LABEL[metric] || [metric, 'items'];
      current.warnings.push({ source: dept, issue_type: 'small_sample', affects: metric, record_ids: [],
        detail: smallNow
          ? `${label} is based on only ${n} ${unit} this period (${pn == null ? 'n/a' : pn} in the comparison period), so it and its change are indicative, not a trend`
          : `${label}'s change is based on only ${pn} ${unit} in the comparison period (${n} this period), so the change is indicative, not a trend` });
    }
  }

  // Record-level problems that keep a row out of EVERY period (e.g. an invalid date) are always reported
  const undatable = [];
  if (sources.sales) {
    const bad = sources.sales.filter((r) => !r.record_date);
    if (bad.length) undatable.push({ source: 'sales', issue_type: 'invalid_date', affects: 'all sales metrics', record_ids: bad.map((r) => r.lead_id), detail: `${plural(bad.length, 'sales record has', 'sales records have')} a missing or impossible date and ${bad.length === 1 ? 'is' : 'are'} excluded from every period` });
  }
  spendIssues.forEach((i) => undatable.push({ ...i, affects: 'marketing_spend', record_ids: [] }));

  // Values that look wrong (negative, far above normal, dated after the report date) are counted but flagged
  const SUSPECT = {
    sales: { id: 'lead_id', dates: ['record_date'], noun: ['sales record', 'sales records'] },
    projects: { id: 'project_id', dates: ['kickoff_date', 'completed_date'], noun: ['project', 'projects'] },
    people: { id: 'employee_id', dates: ['application_date', 'offer_accepted_date', 'start_date', 'exit_date'], noun: ['person', 'people'] },
  };
  for (const [dept, cfg] of Object.entries(SUSPECT)) {
    const hits = (sources[dept] || []).filter((r) => r.suspicious && cfg.dates.some((f) => inRange(r[f], p)));
    if (!hits.length) continue;
    const ids = hits.map((r) => r[cfg.id]);
    current.warnings.push({ source: dept, issue_type: 'suspicious_value', affects: `${dept} metrics`, record_ids: ids,
      detail: `${plural(hits.length, cfg.noun[0], cfg.noun[1])} in this period ${hits.length === 1 ? 'has a value that looks' : 'have values that look'} wrong (negative, far above normal, or dated after the report date) and ${hits.length === 1 ? 'is' : 'are'} still counted: ${ids.slice(0, 5).join(', ')}${ids.length > 5 ? ', …' : ''}. Check ${hits.length === 1 ? 'it' : 'them'} in the source` });
  }

  for (const dept of ['sales', 'projects', 'people']) {
    if (!sources[dept]) current.warnings.push({ source: dept, issue_type: 'source_unavailable', affects: `all ${dept} metrics`, record_ids: [], detail: `${dept} data could not be loaded for this run` });
  }
  if (p.compare.partial) current.warnings.push({ source: 'system', issue_type: 'partial_comparison', affects: 'all comparisons', record_ids: [], detail: `The comparison period (${p.compare.start} to ${p.compare.end}) starts where the source data begins (${settings.dataStart}). People Ops records only start then, so headcount in the comparison period is understated and headcount changes look larger than they really are` });

  return {
    period: p,
    metrics: current.metrics,
    previous_metrics: previous.metrics,
    changes: changes(current.metrics, previous.metrics),
    warnings: [...undatable, ...current.warnings],
  };
}

// Small, fast, dependency-free hash (cyrb53) for the insights fingerprint. Not for security.
function fingerprint(obj) {
  const str = JSON.stringify(obj, Object.keys(flatKeys(obj)).sort());
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
}
function flatKeys(o, acc = {}) {
  if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) { acc[k] = 1; flatKeys(v, acc); }
  return acc;
}

if (typeof module !== 'undefined') {
  module.exports = {
    DEFAULTS, parseDate, parseAmount, cleanSales, cleanProjects, cleanPeople,
    buildPeriod, buildReport, monthlySpend, spendForPeriod, headcountOn, fingerprint, unusableShare,
  };
}
