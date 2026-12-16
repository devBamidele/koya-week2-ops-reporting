// Builds the "Model Trial" n8n workflow: the same report input sent to several model/effort setups,
// with measured tokens, time and cost saved to Supabase (table model_trials).
//   node n8n/build-model-trial.js
// Writes n8n/model-trial/model-trial.json (your copy, git-ignored) and model-trial.clean.json (placeholders).
//
// Why a frozen input: every setup must answer the identical question, or the comparison means nothing.
// The input is built here from the local copies of the three sources (test-data/), which match the live
// sources record for record (148 / 74 / 92), with the same engine and prompt the production workflow uses.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const E = require('../engine/reporting-engine.js');
const I = require('../engine/insights.js');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const lib = (p) => read(p).replace(/\nif \(typeof module !== 'undefined'\) \{[\s\S]*?\n\}\n?$/, '\n');

// ── frozen inputs, built exactly as the Build Reports node builds them ──
function parseCsv(file) {
  const t = fs.readFileSync(file, 'utf8').replace(/^﻿/, '');
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) { if (c === '"' && t[i + 1] === '"') { f += '"'; i++; } else if (c === '"') q = false; else f += c; }
    else if (c === '"') q = true; else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && t[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; }
    else f += c;
  }
  if (f !== '' || row.length) { row.push(f); rows.push(row); }
  const [head, ...body] = rows.filter((r) => r.some((v) => v !== ''));
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])));
}
const dir = path.join(ROOT, 'test-data');
const sales = E.cleanSales(parseCsv(path.join(dir, 'sales.csv')));
const projects = E.cleanProjects(parseCsv(path.join(dir, 'projects.csv')));
const people = E.cleanPeople(JSON.parse(fs.readFileSync(path.join(dir, 'people.json'), 'utf8')).records);
const sources = { sales: sales.records, projects: projects.records, people: people.records };
const ownersByTeam = {};
for (const r of sources.projects) if (r.team && r.owner) ownersByTeam[r.team] = [...new Set([...(ownersByTeam[r.team] || []), r.owner])];

const PERIODS = ['last_30', 'ytd']; // most caveats / most data
const INPUTS = Object.fromEntries(PERIODS.map((k) => {
  const rep = E.buildReport(k, sources, E.DEFAULTS, {});
  return [k, I.buildClaudeInput(rep, rep.warnings, ownersByTeam)];
}));

// What n8n's Structured Output Parser adds to the production prompt, so the trial asks for the same shape.
const FORMAT = `\n\nYou must format your output as a JSON value that adheres to the JSON Schema below. Your output will be parsed and type-checked, so make sure every field matches the schema exactly and there are no trailing commas. Return only the JSON inside a markdown code block:\n\`\`\`json\n${JSON.stringify(I.OUTPUT_SCHEMA)}\n\`\`\``;

const uid = (name) => crypto.createHash('md5').update('trial:' + name).digest('hex').replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/, '$1-$2-$3-$4-$5');

function build(ids) {
  const nodes = []; const connections = {};
  const node = (name, type, typeVersion, position, parameters, extra = {}) => nodes.push({ parameters, id: uid(name), name, type, typeVersion, position, ...extra });
  const link = (from, to, output = 0, input = 0) => {
    connections[from] = connections[from] || { main: [] };
    while (connections[from].main.length <= output) connections[from].main.push([]);
    connections[from].main[output].push({ node: to, type: 'main', index: input });
  };

  node('Explain', 'n8n-nodes-base.stickyNote', 1, [-40, -260], { width: 760, height: 220, color: 4, content:
`## Model trial: which Claude setup should write the insights?
Sends the **same frozen report input** (last 30 days and year to date) to each setup in **Trial Plan**, one call at a time, and records what the API itself reports: input and output tokens (thinking included), time taken, cost from those token counts, and whether the production checker passes the answer.
Results go to the private Supabase table **model_trials**. Run it by hand; it is not part of the daily workflow. Cost: well under 1 USD for the default plan.` });

  node('Run Trial', 'n8n-nodes-base.manualTrigger', 1, [0, 0], {});
  node('Settings', 'n8n-nodes-base.set', 3.4, [220, 0], {
    assignments: { assignments: [
      { id: uid('s1'), name: 'supabase_url', value: ids.supabase_url, type: 'string' },
      { id: uid('s2'), name: 'repeats', value: 2, type: 'number' },
      { id: uid('s3'), name: 'max_tokens', value: 8000, type: 'number' },
    ] }, options: {},
  });

  node('Trial Plan', 'n8n-nodes-base.code', 2, [440, 0], { jsCode:
`// One item per call. Order: repeat → period → setup, so each setup is spread across the run.
const S = $('Settings').first().json;
const SETUPS = [
  { model: 'claude-sonnet-5-5', effort: 'low' },     // production today
  { model: 'claude-sonnet-5-5', effort: 'medium' },
  { model: 'claude-haiku-5-5', effort: 'low' },
  { model: 'claude-haiku-5-5', effort: 'medium' },
];
const INPUTS = ${JSON.stringify(INPUTS)};
const PROMPT_VERSION = ${JSON.stringify(I.PROMPT_VERSION)};
const PROMPT = ${I.buildPrompt.toString()};
const FORMAT = ${JSON.stringify(FORMAT)};
const batch = new Date().toISOString();
const items = [];
for (let r = 1; r <= (Number(S.repeats) || 1); r++) {
  for (const period_key of Object.keys(INPUTS)) {
    for (const s of SETUPS) {
      items.push({ json: {
        batch, period_key, repeat_no: r, prompt_version: PROMPT_VERSION, ...s,
        request: {
          model: s.model,
          max_tokens: Number(S.max_tokens) || 8000,
          thinking: { type: 'adaptive' },
          output_config: { effort: s.effort },
          messages: [{ role: 'user', content: PROMPT(INPUTS[period_key]) + FORMAT }],
        },
      } });
    }
  }
}
return items;` });

  node('One at a Time', 'n8n-nodes-base.splitInBatches', 3, [660, 0], { batchSize: 1, options: {} });
  node('Stamp Start', 'n8n-nodes-base.code', 2, [880, 120], { mode: 'runOnceForEachItem', jsCode:
`// Time is measured around the API call only.
return { json: { ...$json, started_at: Date.now() } };` });
  node('Call Claude', 'n8n-nodes-base.httpRequest', 4.2, [1100, 120], {
    method: 'POST', url: 'https://api.anthropic.com/v1/messages',
    authentication: 'predefinedCredentialType', nodeCredentialType: 'anthropicApi',
    sendHeaders: true, headerParameters: { parameters: [{ name: 'anthropic-version', value: '2023-06-01' }] },
    sendBody: true, specifyBody: 'json', jsonBody: '={{ JSON.stringify($json.request) }}',
    options: { timeout: 240000 },
  }, { onError: 'continueRegularOutput' });
  node('Score', 'n8n-nodes-base.code', 2, [1320, 120], { mode: 'runOnceForEachItem', jsCode:
`// ===== Shared checker (source: engine/insights.js, the same code production uses) =====
${lib('engine/insights.js')}
// ===== This node =====
// Prices per million tokens (input, output), checked 14 Dec 2026 with the claude-api skill.
const PRICES = { 'claude-sonnet-5-5': [2, 10], 'claude-haiku-5-5': [0.10, 0.50] };
const INPUTS = ${JSON.stringify(INPUTS)};
const plan = $('Stamp Start').item.json;
const latency_ms = Date.now() - plan.started_at;
const res = $json;
const row = { batch: plan.batch, period_key: plan.period_key, model: plan.model, effort: plan.effort, repeat_no: plan.repeat_no,
  prompt_version: plan.prompt_version, latency_ms, input_tokens: null, output_tokens: null, cost_usd: null,
  stop_reason: null, verification: null, checks: null, content: null, error: null };

if (!res || res.error || !Array.isArray(res.content)) {
  row.status = 'api_error';
  row.error = JSON.stringify(res && (res.error || res)).slice(0, 1000);
  return { json: row };
}
const u = res.usage || {};
row.input_tokens = u.input_tokens ?? null;
row.output_tokens = u.output_tokens ?? null;   // includes thinking tokens, billed as output
row.stop_reason = res.stop_reason || null;
const [pin, pout] = PRICES[plan.model] || [null, null];
if (pin !== null && row.input_tokens !== null) row.cost_usd = Math.round(((row.input_tokens * pin + row.output_tokens * pout) / 1e6) * 1e6) / 1e6;

const text = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
let parsed = null;
try {
  const m = text.match(/\`\`\`(?:json)?\\s*([\\s\\S]*?)\`\`\`/);
  parsed = JSON.parse(m ? m[1] : text);
  if (parsed && parsed.output && !parsed.executive_summary) parsed = parsed.output;
} catch (e) { /* stays null */ }
if (!parsed || typeof parsed.executive_summary !== 'string') {
  row.status = 'parse_error';
  row.error = ('Could not read JSON from the answer: ' + text.slice(0, 600));
  return { json: row };
}
row.content = parsed;
let v;
try {
  v = verifyInsights({ output: parsed }, INPUTS[plan.period_key]); // same shape n8n's parser hands to Check Insights
} catch (e) {
  v = { status: 'unavailable', verification: { reason: 'checker could not read the answer: ' + e.message } };
}
row.verification = v.verification;
if (v.status === 'unavailable') {   // wrong shape: a failed answer for this setup, recorded, not a crash
  row.status = 'parse_error';
  row.error = v.verification.reason;
  return { json: row };
}
row.status = v.status === 'ok' ? 'ok' : 'unverified';

// Rule checks a reader would otherwise do by eye.
const all = JSON.stringify(parsed);
const sentences = all.split(/(?<=[.!?])\\s+/);
row.checks = {
  risks: (parsed.risks || []).length,
  actions: (parsed.actions || []).length,
  actions_with_owner: (parsed.actions || []).filter((a) => a.owner && a.owner.trim().length > 2).length,
  currency_words: (all.match(/\\b(pound|pounds|dollars?|euros?)\\b|[£$€]/gi) || []).length,
  snapshot_trend_claims: sentences.filter((s) => /(blocked|overdue)/i.test(s) && /(\\brose\\b|rising|increas|grew|growing|tripl|doubl|jump)/i.test(s) && !/cannot|can't|not possible|no status history|today only|snapshot/i.test(s)).length,
  small_sample_mentions: (all.match(/small sample/gi) || []).length,
  summary_words: parsed.executive_summary.split(/\\s+/).length,
  total_chars: all.length,
};
return { json: row };` });

  node('Save Trials', 'n8n-nodes-base.httpRequest', 4.2, [880, -160], {
    method: 'POST', url: '={{ $(\'Settings\').first().json.supabase_url }}/rest/v1/model_trials',
    authentication: 'predefinedCredentialType', nodeCredentialType: 'supabaseApi',
    sendBody: true, specifyBody: 'json', jsonBody: '={{ JSON.stringify($input.all().map(i => i.json)) }}',
    options: {},
  }, { executeOnce: true, retryOnFail: true, maxTries: 3, waitBetweenTries: 3000 });
  node('Summary', 'n8n-nodes-base.code', 2, [1100, -160], { jsCode:
`// Averages per setup, for a quick look in n8n. The full rows are in Supabase.
const rows = $('One at a Time').all().map((i) => i.json);
const groups = {};
for (const r of rows) (groups[r.model + ' / ' + r.effort] ||= []).push(r);
const avg = (a) => (a.length ? Math.round(a.reduce((x, y) => x + y, 0) / a.length) : null);
return Object.entries(groups).map(([setup, rs]) => ({ json: {
  setup, calls: rs.length,
  passed_checker: rs.filter((r) => r.status === 'ok').length,
  avg_input_tokens: avg(rs.map((r) => r.input_tokens).filter((x) => x != null)),
  avg_output_tokens: avg(rs.map((r) => r.output_tokens).filter((x) => x != null)),
  avg_seconds: avg(rs.map((r) => r.latency_ms)) / 1000,
  avg_cost_usd: Math.round(rs.reduce((x, r) => x + (r.cost_usd || 0), 0) / rs.length * 1e5) / 1e5,
} }));` });

  link('Run Trial', 'Settings');
  link('Settings', 'Trial Plan');
  link('Trial Plan', 'One at a Time');
  link('One at a Time', 'Save Trials', 0);
  link('One at a Time', 'Stamp Start', 1);
  link('Stamp Start', 'Call Claude');
  link('Call Claude', 'Score');
  link('Score', 'One at a Time');
  link('Save Trials', 'Summary');

  return { name: 'Koya Ops Reporting – Model Trial', nodes, connections, settings: { executionOrder: 'v1' }, pinData: {} };
}

const out = path.join(ROOT, 'n8n', 'model-trial');
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'model-trial.json'), JSON.stringify(build({ supabase_url: (fs.existsSync(path.join(__dirname, 'ids.local.json')) ? JSON.parse(fs.readFileSync(path.join(__dirname, 'ids.local.json'), 'utf8')).supabase_url : null) || 'PASTE_SUPABASE_PROJECT_URL_HERE' }), null, 2));
fs.writeFileSync(path.join(out, 'model-trial.clean.json'), JSON.stringify(build({ supabase_url: 'PASTE_SUPABASE_PROJECT_URL_HERE' }), null, 2));
console.log('Built n8n/model-trial/model-trial.json and model-trial.clean.json');
for (const k of PERIODS) console.log(`  ${k}: prompt ≈ ${Math.round((I.buildPrompt(INPUTS[k]) + FORMAT).length / 4)} tokens (rough, 4 chars per token)`);
