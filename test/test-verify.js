// Checks the Claude-output checker with a good answer and a bad one (no Claude call).
const fs = require('fs');
const E = require('../engine/reporting-engine.js');
const I = require('../engine/insights.js');
const csv = (f) => { const [h, ...rows] = fs.readFileSync(f, 'utf8').replace(/^﻿/, '').trim().split(/\r?\n/).map((l) => l.split(',')); return rows.map((r) => Object.fromEntries(h.map((k, i) => [k, r[i]]))); };
const s = E.cleanSales(csv('test-data/sales.csv')).records;
const p = E.cleanProjects(csv('test-data/projects.csv')).records;
const pe = E.cleanPeople(JSON.parse(fs.readFileSync('test-data/people.json')).records).records;
const rep = E.buildReport('ytd', { sales: s, projects: p, people: pe });
const input = I.buildClaudeInput(rep, rep.warnings, { Data: ['Mide'] });

const good = { executive_summary: 'Revenue won reached 189,450 with a stable 60% win rate. Delivery is the main concern: on-time completion is 55% and 12 open projects are overdue.',
  risks: [{ title: 'Late delivery', department: 'projects', severity: 'high', explanation: 'Only 55% finished on time; 10 went over budget.', evidence: [{ metric: 'projects.on_time_completion_rate_pct', value: 55 }, { metric: 'projects.delivery_load_by_team.Data.late', value: rep.metrics.projects.delivery_load_by_team.Data.late }] }],
  no_risks_reason: null, actions: [{ action: 'Review the 12 overdue projects', owner: 'Delivery leads', addresses: 'Late delivery' }],
  data_quality_warnings: [{ issue: 'One sales record has an impossible date', impact: 'Minor' }], department_notes: { sales: 'Partner led with 43,700.', projects: 'x', people: 'Headcount grew from 54 to 81.' } };
const bad = JSON.parse(JSON.stringify(good));
bad.executive_summary = 'Revenue won reached 250,000, up 35% on last year.';
bad.risks[0].evidence[0].value = 48;

console.log('GOOD →', JSON.stringify(I.verifyInsights({ output: good }, input)).slice(0, 200));
const b = I.verifyInsights({ output: bad }, input);
console.log('BAD  →', b.status, JSON.stringify(b.verification));
console.log('FAIL →', JSON.stringify(I.verifyInsights({ error: { message: 'Bad request' } }, input)));
console.log('Prompt size ≈', Math.round(I.buildPrompt(input).length / 4), 'tokens');
// The live case from the model trial: evidence came back as an object, not a list
const malformed = JSON.parse(JSON.stringify(good));
malformed.risks[0].evidence = { 0: null, 1: null };
console.log('SHAPE →', JSON.stringify(I.verifyInsights({ output: malformed }, input).verification));

// Regression (live, 16 Dec): a correct figure cited with a "metrics." prefix was marked unverified
{
  const { verifyInsights: v } = require('../engine/insights.js');
  const input = { metrics: { sales: { revenue_won: 34200 } }, changes: {} };
  const ans = { executive_summary: 'Revenue won was 34,200.', risks: [{ title: 'x', department: 'sales', severity: 'low', explanation: 'Revenue won 34,200.',
    evidence: [{ metric: 'metrics.sales.revenue_won', value: 34200 }, { metric: 'sales.revenue_won', value: 34200 }] }],
    no_risks_reason: null, actions: [], data_quality_warnings: [], department_notes: {} };
  const r = v({ output: ans }, input);
  console.log('PREFIX →', r.status, JSON.stringify(r.verification.evidence_mismatches));
  const wrong = v({ output: { ...ans, risks: [{ ...ans.risks[0], evidence: [{ metric: 'metrics.sales.revenue_won', value: 99999 }] }] } }, input);
  console.log('PREFIX, WRONG VALUE →', wrong.status);
}
