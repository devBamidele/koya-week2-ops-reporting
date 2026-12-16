// Checks each source, cleans it, falls back to the last good copy if a source is down,
// then builds one report (metrics + warnings + Claude prompt + fingerprint) per period.
const S = $('Settings').first().json;
const ctx = $('Get Run Context').first().json;
const req = $('Validate Request').first().json;
const settings = { referenceDate: S.reference_date, dataStart: S.data_start, minSample: Number(S.min_sample) || 5,
  outlierFactor: Number(S.outlier_factor) || 10, maxUnusableRatio: Number(S.max_unusable_ratio) || 0.2 };
const lastCounts = (ctx.last_good_run && ctx.last_good_run.source_status) || {};
const minRatio = Number(S.min_rows_ratio) || 0.5;
const LABEL = { sales: 'Sales', projects: 'Project Delivery', people: 'People Ops' };
const EXPECTED = {
  sales: ['date', 'lead_id', 'status', 'deal_amount', 'marketing_spend', 'lead_source'],
  projects: ['project_id', 'team', 'kickoff_date', 'due_date', 'status', 'budgeted_cost'],
  people: ['employee_id', 'department', 'application_date', 'start_date', 'status'],
};

let peopleExpected = null;
function fetched(nodeName, extract) {
  let items;
  try { items = $(nodeName).all(); } catch (e) { return { error: `${nodeName} did not run` }; }
  const bad = items.find((i) => i.json && i.json.error);
  if (bad) {
    const e = bad.json.error;
    return { error: typeof e === 'string' ? e : e.message || JSON.stringify(e) };
  }
  try { return { rows: extract(items) }; } catch (e) { return { error: `unexpected response: ${e.message}` }; }
}
const got = {
  sales: fetched('Get Sales Rows', (items) => items.map((i) => i.json).filter((r) => Object.keys(r).length)),
  // Airtable leaves blank fields out of a record entirely; that is fine, cleaning treats missing as blank
  projects: fetched('Get Projects', (items) => items.map((i) => (i.json.fields ? { ...i.json.fields } : i.json)).filter((r) => Object.keys(r).length)),
  people: fetched('Get People', (items) => {
    const j = items[0] && items[0].json;
    if (!j || !Array.isArray(j.records)) throw new Error('no "records" list in the API response');
    // The API states how many records exist; checked in problemWith below
    peopleExpected = Number(j.total_available_records) || null;
    return j.records;
  }),
};

// A source that is empty, has lost columns, or shrank sharply is treated as DOWN, never as "zero"
function problemWith(name) {
  const f = got[name];
  if (f.error) return `could not be fetched (${String(f.error).slice(0, 200)})`;
  if (!f.rows.length) return 'returned no rows';
  // Fewer records than the API says exist: it has started splitting results into pages and we only got the first
  if (name === 'people' && peopleExpected && f.rows.length < peopleExpected) {
    return `sent only ${f.rows.length} of the ${peopleExpected} records it says exist (it may have started splitting results into pages)`;
  }
  const keys = new Set();
  f.rows.forEach((r) => Object.keys(r).forEach((k) => keys.add(k)));
  const missing = EXPECTED[name].filter((k) => !keys.has(k));
  if (missing.length) return `is missing expected column(s): ${missing.join(', ')}`;
  const prev = lastCounts[name] && lastCounts[name].rows;
  if (prev && f.rows.length < prev * minRatio) return `returned only ${f.rows.length} rows, down from ${prev} on the last good run`;
  return null;
}

const cleaners = { sales: (rows) => cleanSales(rows, settings), projects: (rows) => cleanProjects(rows, settings), people: (rows) => cleanPeople(rows, settings) };
const now = new Date().toISOString();
const sources = {}, freshness = {}, sourceStatus = {}, recordsToSave = {}, runWarnings = [];
let recordIssues = [];

for (const name of ['sales', 'projects', 'people']) {
  let problem = problemWith(name);
  let c = null;
  if (!problem) {
    c = cleaners[name](got[name].rows);
    // Most rows unusable (no ID or date) usually means the source's format changed: treat as down, not as data
    const u = unusableShare(name, got[name].rows.length, c.records);
    if (u.share > settings.maxUnusableRatio) {
      problem = `has ${u.count} of ${got[name].rows.length} rows with no usable ID or date (more than ${Math.round(settings.maxUnusableRatio * 100)}%); the format may have changed`;
    }
  }
  if (!problem) {
    sources[name] = c.records;
    freshness[name] = now;
    // Unchanged since the last good run? Then nothing is re-sent or re-saved: the stored copy is only confirmed.
    const hash = fingerprint(c.records);
    const unchanged = Boolean(lastCounts[name] && lastCounts[name].hash === hash);
    recordsToSave[name] = unchanged ? 'unchanged' : c.records;
    if (!unchanged) recordIssues = recordIssues.concat(c.issues);
    sourceStatus[name] = { ok: true, rows: c.records.length, issues: c.issues.length, hash, unchanged };
  } else {
    const stored = (ctx.stored && ctx.stored[name]) || [];
    recordsToSave[name] = null; // never overwrite the last good copy
    sourceStatus[name] = { ok: false, reason: problem, used_fallback: stored.length > 0, fallback_rows: stored.length };
    if (stored.length) {
      sources[name] = stored;
      freshness[name] = ctx.stored_as_of[name];
      runWarnings.push({ source: name, issue_type: 'source_unavailable', affects: `all ${name} metrics`, record_ids: [],
        detail: `${LABEL[name]} data ${problem}. Showing the last good copy from ${String(ctx.stored_as_of[name]).slice(0, 16).replace('T', ' ')} UTC.` });
    } else {
      sources[name] = null;
      freshness[name] = null;
      runWarnings.push({ source: name, issue_type: 'source_unavailable', affects: `all ${name} metrics`, record_ids: [],
        detail: `${LABEL[name]} data ${problem}, and no earlier copy exists, so ${LABEL[name]} metrics are missing.` });
    }
  }
}

const ownersByTeam = {};
for (const r of sources.projects || []) {
  if (!r.team || !r.owner) continue;
  ownersByTeam[r.team] = [...new Set([...(ownersByTeam[r.team] || []), r.owner])];
}

const toRow = (w) => ({ source: w.source, record_id: (w.record_ids || []).join(', ') || null, issue_type: w.issue_type,
  field: w.field || null, detail: w.detail, affects: w.affects || null });

return req.periods.map((key, idx) => {
  const rep = buildReport(key, sources, settings, { start: S.custom_start, end: S.custom_end });
  // buildReport already warns about sources with no data at all; keep our fuller wording instead
  const warnings = [...runWarnings, ...rep.warnings.filter((w) => w.issue_type !== 'source_unavailable')];
  const claudeInput = buildClaudeInput(rep, warnings, ownersByTeam);
  const fp = fingerprint({ input: claudeInput, model: S.claude_model, effort: S.claude_effort, prompt: PROMPT_VERSION });
  const json = {
    period_key: key,
    report: {
      period_key: key, period_start: rep.period.start, period_end: rep.period.end,
      compare_start: rep.period.compare.start, compare_end: rep.period.compare.end,
      metrics: { ...rep.metrics, _period: { label: rep.period.label, days: rep.period.days, compare_basis: rep.period.compare.basis }, _changes: rep.changes },
      previous_metrics: rep.previous_metrics,
      source_freshness: freshness,
      fingerprint: fp,
      warnings: warnings.map(toRow),
    },
    claude_input: claudeInput,
    prompt: buildPrompt(claudeInput),
    fingerprint: fp,
  };
  if (idx === 0) json.run = { started_at: now, trigger: S.trigger, source_status: sourceStatus, records: recordsToSave, record_issues: recordIssues.map((i) => toRow({ ...i, record_ids: i.record_id ? [i.record_id] : [] })) };
  return { json };
});
