// Builds the importable n8n workflows from the tested engine + code-node scripts.
//   node n8n/build-workflow.js
// Writes:
//   workflows/ops-reporting.json        – your copy (your IDs filled in, alert email still a placeholder)
//   workflows/ops-reporting.clean.json  – submission copy (every ID is a PASTE_..._HERE placeholder)
//   workflows/error-alerts.json         – crash alerts (Error Trigger)
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const lib = (p) => read(p).replace(/\nif \(typeof module !== 'undefined'\) \{[\s\S]*?\n\}\n?$/, '\n'); // drop node-only export
const ENGINE = lib('engine/reporting-engine.js');
const INSIGHTS = lib('engine/insights.js');
const code = (file, withLibs) =>
  (withLibs ? `// ===== Shared engine (source: engine/*.js in the project folder; tested locally) =====\n${ENGINE}\n${INSIGHTS}\n// ===== This node =====\n` : '') +
  read(`n8n/code/${file}`);
const { OUTPUT_SCHEMA, PROMPT_VERSION } = require('../engine/insights.js');

// Your own IDs live in n8n/ids.local.json (git-ignored), so they never reach the repo.
// Without that file, "your copy" is built with the same placeholders as the clean copy.
const LOCAL = path.join(__dirname, 'ids.local.json');
const CLEAN = {
  supabase_url: 'PASTE_SUPABASE_PROJECT_URL_HERE',
  sales_sheet_id: 'PASTE_SALES_SHEET_ID_HERE',
  airtable_base_id: 'PASTE_AIRTABLE_BASE_ID_HERE',
  airtable_table_id: 'PASTE_AIRTABLE_TABLE_ID_HERE',
  alert_email: 'PASTE_ALERT_EMAIL_HERE',
  dashboard_origins: 'PASTE_DASHBOARD_URL_HERE',
  supabase_publishable_key: 'PASTE_SUPABASE_PUBLISHABLE_KEY_HERE',
};
const MINE = { ...CLEAN, ...(fs.existsSync(LOCAL) ? JSON.parse(fs.readFileSync(LOCAL, 'utf8')) : {}) };

const uid = (name) => crypto.createHash('md5').update(name).digest('hex').replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/, '$1-$2-$3-$4-$5');
const SB = "={{ $('Settings').first().json.supabase_url }}";

function build(ids) {
  const nodes = [];
  const connections = {};
  const node = (name, type, typeVersion, position, parameters, extra = {}) => {
    nodes.push({ parameters, id: uid(name), name, type, typeVersion, position, ...extra });
  };
  const link = (from, to, output = 0, type = 'main', input = 0) => {
    connections[from] = connections[from] || {};
    connections[from][type] = connections[from][type] || [];
    while (connections[from][type].length <= output) connections[from][type].push([]);
    connections[from][type][output].push({ node: to, type, index: input });
  };
  const note = (name, x, y, w, h, color, content) =>
    node(name, 'n8n-nodes-base.stickyNote', 1, [x, y], { content, width: w, height: h, color });
  const set = (name, pos, fields, includeOther) =>
    node(name, 'n8n-nodes-base.set', 3.4, pos, {
      assignments: { assignments: fields.map(([n, v, t = 'string']) => ({ id: uid(name + n), name: n, value: v, type: t })) },
      includeOtherFields: !!includeOther,
      options: {},
    });
  const codeNode = (name, pos, jsCode, extra) => node(name, 'n8n-nodes-base.code', 2, pos, { jsCode }, extra);
  const supabaseRpc = (name, pos, fn, body, extra) =>
    node(name, 'n8n-nodes-base.httpRequest', 4.2, pos, {
      method: 'POST',
      url: `${SB}/rest/v1/rpc/${fn}`,
      authentication: 'predefinedCredentialType',
      nodeCredentialType: 'supabaseApi',
      sendBody: true,
      specifyBody: 'json',
      jsonBody: body,
      options: {},
    }, { retryOnFail: true, maxTries: 3, waitBetweenTries: 3000, ...extra });
  const ifTrue = (name, pos, expr) =>
    node(name, 'n8n-nodes-base.if', 2.2, pos, {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'loose', version: 2 },
        conditions: [{ id: uid(name), leftValue: expr, rightValue: '', operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and',
      },
      options: {},
    });

  // ── Notes ──
  note('Note: Start', -60, -40, 900, 760, 4, '## 1. Start\nDaily at 06:00, by hand, or from the dashboard (Refresh / custom range).\n\n**Set your values in Settings.** Dashboard requests must carry the login of an **approved viewer** (checked with Supabase), then real dates inside the data range, at most N custom reports an hour, one update at a time, and Update now at most once every 5 minutes.');
  note('Note: Collect', 860, -40, 760, 760, 5, '## 2. Collect and check\nEach source is retried 3 times. A source that fails, comes back empty, loses columns or shrinks sharply is treated as **down** (never as zero) and the last good copy from Supabase is used instead.');
  note('Note: Analyse', 1640, -40, 1200, 760, 6, '## 3. Calculate and analyse\nCode calculates every metric. Claude only explains them.\nPeriods whose numbers have not changed reuse saved insights: **no Claude call**. Every number Claude cites is checked against the data.');
  note('Note: Save', 2860, -40, 940, 760, 3, '## 4. Save, reply, alert\nOne all-or-nothing save to Supabase (`save_run`). The dashboard only ever reads complete runs.\nAlerts are throttled: one per problem every few hours.');

  // ── 1. Start ──
  node('Daily 06:00', 'n8n-nodes-base.scheduleTrigger', 1.2, [0, 100], { rule: { interval: [{ triggerAtHour: 6 }] } });
  node('Run by Hand', 'n8n-nodes-base.manualTrigger', 1, [0, 280], {});
  node('Dashboard Request', 'n8n-nodes-base.webhook', 2, [0, 460], {
    httpMethod: 'POST', path: 'koya-ops-report', responseMode: 'responseNode', options: { allowedOrigins: ids.dashboard_origins },
  }, { webhookId: uid('koya-ops-report-webhook') });

  set('Mark: Scheduled', [200, 100], [['trigger', 'schedule'], ['custom_start', ''], ['custom_end', '']]);
  set('Mark: Manual', [200, 280], [['trigger', 'manual'], ['custom_start', ''], ['custom_end', '']]);
  // Login check: Supabase answers {viewer:true} only for a valid token whose email is on the approved list.
  node('Check Viewer', 'n8n-nodes-base.httpRequest', 4.2, [200, 640], {
    method: 'POST',
    url: `${ids.supabase_url}/rest/v1/rpc/check_viewer`,
    sendHeaders: true,
    headerParameters: { parameters: [
      { name: 'apikey', value: ids.supabase_publishable_key },
      { name: 'Authorization', value: "={{ 'Bearer ' + (($json.body && $json.body.access_token) || 'missing') }}" },
    ] },
    sendBody: true,
    specifyBody: 'json',
    jsonBody: '={}',
    options: { timeout: 10000 },
  }, { onError: 'continueRegularOutput', alwaysOutputData: true });
  set('Mark: Dashboard', [420, 640], [
    ['trigger', "={{ (($('Dashboard Request').first().json.body || {}).action === 'custom') ? 'custom' : 'refresh' }}"],
    ['custom_start', "={{ ($('Dashboard Request').first().json.body || {}).start || '' }}"],
    ['custom_end', "={{ ($('Dashboard Request').first().json.body || {}).end || '' }}"],
    ['viewer_ok', '={{ $json.viewer === true }}', 'boolean'],
  ]);
  set('Settings', [420, 280], [
    ['supabase_url', ids.supabase_url],
    ['sales_sheet_id', ids.sales_sheet_id],
    ['sales_sheet_name', 'Sheet1'],
    ['airtable_base_id', ids.airtable_base_id],
    ['airtable_table_id', ids.airtable_table_id],
    ['people_api_url', 'https://week2-people-ops-api.vercel.app/api/people-ops'],
    ['alert_email', ids.alert_email],
    ['dashboard_url', ids.dashboard_origins.split(',')[0]],
    ['reference_date', '2026-06-30'],
    ['data_start', '2025-01-01'],
    ['claude_model', 'claude-sonnet-5-5'],
    ['claude_effort', 'low'],
    ['max_custom_reports_per_hour', 20, 'number'],
    ['alert_cooldown_hours', 3, 'number'],
    ['min_rows_ratio', 0.5, 'number'],
    ['min_sample', 5, 'number'],
    ['outlier_factor', 10, 'number'],
    ['max_unusable_ratio', 0.2, 'number'],
    ['refresh_cooldown_minutes', 5, 'number'],
    ['run_lock_minutes', 10, 'number'],
  ], true);
  supabaseRpc('Get Run Context', [600, 280], 'get_run_context', '={}', {});
  codeNode('Validate Request', [780, 280], code('validate-request.js', true));
  ifTrue('Request OK?', [780, 500], '={{ $json.ok }}');
  // One update at a time, and "Update now" at most once every few minutes (checked atomically in Supabase)
  supabaseRpc('Begin Run', [960, 500], 'begin_run',
    "={{ JSON.stringify({ p_trigger: $('Settings').first().json.trigger, p_lock_minutes: $('Settings').first().json.run_lock_minutes, p_cooldown_minutes: $('Settings').first().json.refresh_cooldown_minutes }) }}", {});
  ifTrue('Run Allowed?', [1140, 500], '={{ $json.ok }}');
  node('Reply: Refused', 'n8n-nodes-base.respondToWebhook', 1.1, [780, 680], {
    respondWith: 'json',
    responseBody: '={{ JSON.stringify({ ok: false, message: $json.message }) }}',
    options: { responseCode: '={{ $json.http_status }}' },
  });

  // ── 2. Collect ──
  const fetchOpts = { retryOnFail: true, maxTries: 3, waitBetweenTries: 5000, onError: 'continueRegularOutput', alwaysOutputData: true, executeOnce: true };
  node('Get Sales Rows', 'n8n-nodes-base.googleSheets', 4.5, [960, 280], {
    operation: 'read',
    documentId: { __rl: true, mode: 'id', value: "={{ $('Settings').first().json.sales_sheet_id }}" },
    sheetName: { __rl: true, mode: 'name', value: "={{ $('Settings').first().json.sales_sheet_name }}" },
    options: {},
  }, fetchOpts);
  node('Get Projects', 'n8n-nodes-base.airtable', 2.1, [1160, 280], {
    operation: 'search',
    base: { __rl: true, mode: 'id', value: "={{ $('Settings').first().json.airtable_base_id }}" },
    table: { __rl: true, mode: 'id', value: "={{ $('Settings').first().json.airtable_table_id }}" },
    returnAll: true,
    options: {},
  }, fetchOpts);
  node('Get People', 'n8n-nodes-base.httpRequest', 4.2, [1360, 280], {
    url: "={{ $('Settings').first().json.people_api_url }}",
    options: { timeout: 30000 },
  }, fetchOpts);

  // ── 3. Analyse ──
  codeNode('Build Reports', [1700, 280], code('build-reports.js', true));
  supabaseRpc('Find Cached Insights', [1900, 280], 'find_insights',
    "={{ JSON.stringify({ p_fingerprints: $('Build Reports').all().map(i => i.json.fingerprint) }) }}",
    { executeOnce: true, alwaysOutputData: true });
  codeNode('Pick New Periods', [2100, 280], code('pick-new-periods.js', false), { alwaysOutputData: true });
  ifTrue('Needs Claude?', [2280, 280], '={{ !!$json.prompt }}');
  node('Write Insights', '@n8n/n8n-nodes-langchain.chainLlm', 1.5, [2480, 180], {
    promptType: 'define',
    text: '={{ $json.prompt }}',
    hasOutputParser: true,
  }, { retryOnFail: true, maxTries: 2, waitBetweenTries: 5000, onError: 'continueRegularOutput' });
  // typeVersion 1.5 is the version with Thinking Mode + Effort (matches the Week 1 export)
  node('Claude', '@n8n/n8n-nodes-langchain.lmChatAnthropic', 1.5, [2420, 400], {
    model: { __rl: true, mode: 'id', value: "={{ $('Settings').first().json.claude_model }}" },
    options: { maxTokensToSample: 8000, thinkingMode: 'adaptive', effort: "={{ $('Settings').first().json.claude_effort }}" },
  });
  node('Insight Format', '@n8n/n8n-nodes-langchain.outputParserStructured', 1.2, [2600, 400], {
    schemaType: 'manual',
    inputSchema: JSON.stringify(OUTPUT_SCHEMA, null, 2),
  });
  codeNode('Check Insights', [2700, 180], code('check-insights.js', true));

  // ── 4. Save ──
  codeNode('Collect Results', [2920, 280], code('collect-results.js', false));
  supabaseRpc('Save Run', [3120, 280], 'save_run', '={{ JSON.stringify({ p: $json.payload }) }}', {});
  ifTrue('From Dashboard?', [3320, 160], "={{ ['refresh','custom'].includes($('Settings').first().json.trigger) }}");
  node('Reply to Dashboard', 'n8n-nodes-base.respondToWebhook', 1.1, [3540, 140], {
    respondWith: 'json',
    responseBody: "={{ JSON.stringify({ ok: true, run_id: $json.run_id, report_ids: $json.report_ids, status: $('Collect Results').first().json.run_status }) }}",
    options: {},
  });
  ifTrue('Any Alerts?', [3320, 420], "={{ $('Collect Results').first().json.has_alerts }}");
  node('Email Alert', 'n8n-nodes-base.gmail', 2.1, [3540, 400], {
    sendTo: "={{ $('Settings').first().json.alert_email }}",
    subject: "={{ $('Collect Results').first().json.email_subject }}",
    emailType: 'text',
    message: "={{ $('Collect Results').first().json.email_body }}",
    options: { appendAttribution: false },
  }, { retryOnFail: true, maxTries: 2 });

  // ── Wiring ──
  link('Daily 06:00', 'Mark: Scheduled');
  link('Run by Hand', 'Mark: Manual');
  link('Dashboard Request', 'Check Viewer');
  link('Check Viewer', 'Mark: Dashboard');
  ['Mark: Scheduled', 'Mark: Manual', 'Mark: Dashboard'].forEach((m) => link(m, 'Settings'));
  link('Settings', 'Get Run Context');
  link('Get Run Context', 'Validate Request');
  link('Validate Request', 'Request OK?');
  link('Request OK?', 'Begin Run', 0);
  link('Request OK?', 'Reply: Refused', 1);
  link('Begin Run', 'Run Allowed?');
  link('Run Allowed?', 'Get Sales Rows', 0);
  link('Run Allowed?', 'Reply: Refused', 1);
  link('Get Sales Rows', 'Get Projects');
  link('Get Projects', 'Get People');
  link('Get People', 'Build Reports');
  link('Build Reports', 'Find Cached Insights');
  link('Find Cached Insights', 'Pick New Periods');
  link('Pick New Periods', 'Needs Claude?');
  link('Needs Claude?', 'Write Insights', 0);
  link('Needs Claude?', 'Collect Results', 1);
  link('Claude', 'Write Insights', 0, 'ai_languageModel');
  link('Insight Format', 'Write Insights', 0, 'ai_outputParser');
  link('Write Insights', 'Check Insights');
  link('Check Insights', 'Collect Results');
  link('Collect Results', 'Save Run');
  link('Save Run', 'From Dashboard?');
  link('Save Run', 'Any Alerts?');
  link('From Dashboard?', 'Reply to Dashboard', 0);
  link('Any Alerts?', 'Email Alert', 0);

  return {
    name: 'Koya Ops Reporting',
    nodes,
    connections,
    settings: { executionOrder: 'v1', saveDataSuccessExecution: 'all', saveManualExecutions: true },
    pinData: {},
    meta: { note: `Prompt ${PROMPT_VERSION}. Built by n8n/build-workflow.js` },
  };
}

function buildErrorWorkflow(ids) {
  const p = (name) => uid('err-' + name);
  return {
    name: 'Koya Ops Reporting – Crash Alerts',
    nodes: [
      { parameters: { content: '## Crash alerts\nRuns when the main workflow stops with an error. Records a failed run (so the dashboard history shows it) and emails the details.\n\nIn the main workflow: **Settings (⚙) → Error workflow → this workflow**.', width: 560, height: 420, color: 3 },
        id: p('note'), name: 'Note', type: 'n8n-nodes-base.stickyNote', typeVersion: 1, position: [-40, -60] },
      { parameters: {}, id: p('trigger'), name: 'On Crash', type: 'n8n-nodes-base.errorTrigger', typeVersion: 1, position: [0, 160] },
      { parameters: { assignments: { assignments: [
          { id: p('a1'), name: 'supabase_url', value: ids.supabase_url, type: 'string' },
          { id: p('a2'), name: 'alert_email', value: ids.alert_email, type: 'string' },
        ] }, includeOtherFields: true, options: {} },
        id: p('settings'), name: 'Settings', type: 'n8n-nodes-base.set', typeVersion: 3.4, position: [200, 160] },
      { parameters: {
          method: 'POST', url: '={{ $json.supabase_url }}/rest/v1/runs',
          authentication: 'predefinedCredentialType', nodeCredentialType: 'supabaseApi',
          sendBody: true, specifyBody: 'json',
          jsonBody: "={{ JSON.stringify({ trigger: $json.execution.mode === 'webhook' ? 'refresh' : ($json.execution.mode === 'manual' ? 'manual' : 'schedule'), status: 'failed', error: (($json.execution.lastNodeExecuted || 'unknown node') + ': ' + (($json.execution.error && $json.execution.error.message) || 'unknown error')).slice(0, 1000), finished_at: new Date().toISOString() }) }}",
          options: {} },
        id: p('log'), name: 'Record Failed Run', type: 'n8n-nodes-base.httpRequest', typeVersion: 4.2, position: [400, 160],
        onError: 'continueRegularOutput' },
      { parameters: {
          sendTo: "={{ $('Settings').first().json.alert_email }}",
          subject: '=Operations bulletin update stopped with an error',
          emailType: 'text',
          message: "=The operations bulletin update stopped part-way and did not finish.\nUpdate: {{ $now.setZone('UTC').toFormat('d LLL yyyy, HH:mm') }} UTC ({{ $('Settings').first().json.execution.mode === 'webhook' ? 'from the dashboard' : ($('Settings').first().json.execution.mode === 'manual' ? 'run by hand in n8n' : 'daily 06:00 run') }})\n\nWhat leaders see now\nThe last complete report, unchanged. Nothing half-finished is ever shown. The Issued time on the dashboard will not move until an update succeeds.\n\nWhere it stopped\nStep: {{ $('Settings').first().json.execution.lastNodeExecuted || 'unknown' }}\nError: {{ ($('Settings').first().json.execution.error || {}).message || 'no message' }}\nDetails: {{ $('Settings').first().json.execution.url || 'see Executions in n8n' }}\n\nWhat to do\n1. Open the details link to read the full error.\n2. Common causes: a connection (credential) that has expired, Supabase or a source being unavailable, or a value typed wrongly in Settings.\n3. Fix the cause, then run the workflow by hand in n8n, or press Update now on the dashboard.\n\nIf nothing is done, the next daily run at 06:00 tries again on its own.",
          options: { appendAttribution: false } },
        id: p('mail'), name: 'Email Crash Details', type: 'n8n-nodes-base.gmail', typeVersion: 2.1, position: [600, 160] },
    ],
    connections: {
      'On Crash': { main: [[{ node: 'Settings', type: 'main', index: 0 }]] },
      Settings: { main: [[{ node: 'Record Failed Run', type: 'main', index: 0 }]] },
      'Record Failed Run': { main: [[{ node: 'Email Crash Details', type: 'main', index: 0 }]] },
    },
    settings: { executionOrder: 'v1' },
    pinData: {},
  };
}

const out = path.join(ROOT, 'workflows');
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'ops-reporting.json'), JSON.stringify(build(MINE), null, 2));
fs.writeFileSync(path.join(out, 'ops-reporting.clean.json'), JSON.stringify(build(CLEAN), null, 2));
fs.writeFileSync(path.join(out, 'error-alerts.json'), JSON.stringify(buildErrorWorkflow(MINE), null, 2));
fs.writeFileSync(path.join(out, 'error-alerts.clean.json'), JSON.stringify(buildErrorWorkflow(CLEAN), null, 2));
console.log('Built workflows/: ops-reporting.json, ops-reporting.clean.json, error-alerts.json, error-alerts.clean.json');
