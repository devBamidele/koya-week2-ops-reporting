// Runs the engine on the local copies of the three sources and prints the reports.
// Usage: node test/run-engine.js [period] [start] [end]
const fs = require('fs');
const path = require('path');
const E = require('../engine/reporting-engine.js');

function parseCsv(file) {
  const textIn = fs.readFileSync(file, 'utf8').replace(/^﻿/, '');
  const rows = [];
  let row = [], field = '', q = false;
  for (let i = 0; i < textIn.length; i++) {
    const c = textIn[i];
    if (q) { if (c === '"' && textIn[i + 1] === '"') { field += '"'; i++; } else if (c === '"') q = false; else field += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && textIn[i + 1] === '\n') i++; row.push(field); rows.push(row); row = []; field = ''; }
    else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  const [head, ...body] = rows.filter((r) => r.some((v) => v !== ''));
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])));
}

const dir = path.join(__dirname, '..', 'test-data');
const sales = E.cleanSales(parseCsv(path.join(dir, 'sales.csv')));
const projects = E.cleanProjects(parseCsv(path.join(dir, 'projects.csv')));
const people = E.cleanPeople(JSON.parse(fs.readFileSync(path.join(dir, 'people.json'), 'utf8')).records);

console.log('Rows:', { sales: sales.records.length, projects: projects.records.length, people: people.records.length });
console.log('\nRecord-level issues:');
for (const i of [...sales.issues, ...projects.issues, ...people.issues]) console.log(`  [${i.source}] ${i.record_id}: ${i.detail}`);

const sources = { sales: sales.records, projects: projects.records, people: people.records };
const [, , only, start, end] = process.argv;
for (const key of only ? [only] : ['last_30', 'last_90', 'ytd']) {
  const r = E.buildReport(key, sources, E.DEFAULTS, { start, end });
  console.log(`\n════════ ${r.period.label}: ${r.period.start} → ${r.period.end} (${r.period.days} days) | compared with ${r.period.compare.start} → ${r.period.compare.end} (${r.period.compare.basis})`);
  console.log(JSON.stringify(r.metrics, null, 1));
  console.log('Warnings:'); r.warnings.forEach((w) => console.log(`  [${w.source}] ${w.detail}`));
}
