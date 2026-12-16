import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowDownRight, ArrowRight, ArrowUpRight, Check, Clock, Minus, RefreshCw, TriangleAlert } from 'lucide-react';
import type { FormEvent } from 'react';
import {
  configured, currentSession, isApprovedViewer, onSessionChange, signIn, signOut, loadIssues, loadLatest, loadReportById, requestReport, WEBHOOK_URL,
  type Dept, type Issue, type PeriodKey, type Report, type Run,
} from './data';
import { AREAS, ago, evidenceLabel, evidenceValue, fmt, issued, range, tendency, type MetricDef, type TendencyKind } from './format';

const PERIODS: { key: PeriodKey; label: string }[] = [
  { key: 'last_30', label: '30 days' },
  { key: 'last_90', label: '90 days' },
  { key: 'ytd', label: 'Year to date' },
  { key: 'custom', label: 'Custom' },
];
const STALE_HOURS = 36;
const DATA_MIN = '2025-01-01';
const DATA_MAX = '2026-06-30';

type Load = { state: 'loading' } | { state: 'error'; message: string } | { state: 'ready' };
type Access =
  | { state: 'checking' }
  | { state: 'signed-out' }
  | { state: 'not-approved'; email: string }
  | { state: 'error'; message: string }
  | { state: 'in'; email: string };

/** Nothing is read from the database until a signed-in, approved viewer is confirmed. */
export default function App() {
  const [access, setAccess] = useState<Access>({ state: 'checking' });

  useEffect(() => {
    if (!configured) { setAccess({ state: 'error', message: 'The dashboard is not connected to its database yet.' }); return; }
    let live = true;
    const decide = async () => {
      const session = await currentSession();
      if (!live) return;
      if (!session) { setAccess({ state: 'signed-out' }); return; }
      const email = session.user.email ?? 'this account';
      try {
        const ok = await isApprovedViewer();
        if (live) setAccess(ok ? { state: 'in', email } : { state: 'not-approved', email });
      } catch (e: any) {
        if (live) setAccess({ state: 'error', message: e.message });
      }
    };
    decide();
    const stop = onSessionChange((s) => {
      if (!s) setAccess({ state: 'signed-out' });
    });
    return () => { live = false; stop(); };
  }, []);

  const recheck = async () => {
    setAccess({ state: 'checking' });
    const session = await currentSession();
    if (!session) { setAccess({ state: 'signed-out' }); return; }
    const email = session.user.email ?? 'this account';
    try {
      setAccess((await isApprovedViewer()) ? { state: 'in', email } : { state: 'not-approved', email });
    } catch (e: any) {
      setAccess({ state: 'error', message: e.message });
    }
  };
  const leave = async () => { await signOut(); setAccess({ state: 'signed-out' }); };

  if (access.state === 'in') return <Dashboard email={access.email} onSignOut={leave} />;
  if (access.state === 'signed-out') return <SignIn onDone={recheck} />;
  return (
    <div className="page">
      <header className="mast">
        <div className="mast-top">
          <p className="brand"><strong>Koya Talent</strong> Operations bulletin</p>
        </div>
        <div className="rule" />
      </header>
      {access.state === 'checking' && <p className="state">Checking your sign-in…</p>}
      {access.state === 'not-approved' && (
        <div className="state">
          <p>You are signed in as {access.email}, but this account is not on the list of approved viewers. Ask the bulletin's owner to add it.</p>
          <button className="btn" onClick={leave}>Sign out</button>
        </div>
      )}
      {access.state === 'error' && (
        <div className="state">
          <p>{access.message}</p>
          {configured && <button className="btn" onClick={recheck}>Try again</button>}
        </div>
      )}
    </div>
  );
}

const COVER_AREAS = [
  { name: 'Sales', covers: 'Leads, pipeline, revenue won and win rate' },
  { name: 'Project Delivery', covers: 'Completions, on-time rate, budget and team load' },
  { name: 'People Ops', covers: 'Applications, hires, exits and active headcount' },
];

/** The bulletin's cover: what it is on the left, the sign-in panel on the right. */
function SignIn({ onDone }: { onDone: () => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [reveal, setReveal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    const msg = await signIn(email, password);
    setBusy(false);
    if (msg) { setError(msg); return; }
    onDone();
  }
  return (
    <div className="page cover-page">
      <header className="mast">
        <div className="mast-top">
          <p className="brand"><strong>Koya Talent</strong> Operations bulletin</p>
        </div>
        <div className="rule" />
      </header>

      <main className="cover">
        <h1 className="cover-lede">
          Sales, Project{'\u00a0'}Delivery and People{'\u00a0'}Ops, read in one place. Figures are calculated by code, and every
          number in the narrative is checked against them.
        </h1>

        <ul className="cover-areas" aria-label="What the bulletin covers">
          {COVER_AREAS.map((a) => (
            <li key={a.name}>
              <span className="cover-area">{a.name}</span>
              <span className="muted">{a.covers}</span>
            </li>
          ))}
          <li className="cover-meta">
            <span className="cover-area">Issued</span>
            <span className="muted">Daily at 06:00, for a report date of 30 June 2026</span>
          </li>
        </ul>

        <form className="signin" onSubmit={submit}>
          <h2 className="label">Sign in</h2>
          <label className="field">
            <span>Email</span>
            <input type="email" name="email" autoComplete="username" inputMode="email" spellCheck={false}
              required value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
          <div className="field">
            <div className="field-head">
              <label htmlFor="pw">Password</label>
              <button type="button" className="link reveal" aria-controls="pw" aria-pressed={reveal}
                onClick={() => setReveal((r) => !r)}>{reveal ? 'Hide' : 'Show'}</button>
            </div>
            <input id="pw" type={reveal ? 'text' : 'password'} name="password" autoComplete="current-password"
              required value={password} onChange={(e) => setPassword(e.target.value)} />
          </div>
          {error && (
            <p className="flash caveat signin-error" role="alert">
              <TriangleAlert aria-hidden size={16} strokeWidth={2} />
              <span>{error}</span>
            </p>
          )}
          <button className="btn solid signin-go" type="submit" disabled={busy}>
            {busy ? 'Signing in…' : <>Sign in <ArrowRight aria-hidden size={16} strokeWidth={2} /></>}
          </button>
          <p className="muted signin-note">
            Accounts are issued by the bulletin's owner. There is no public sign-up.
          </p>
        </form>
      </main>

      <footer className="foot">
        <p>All records are fictional. The bulletin is read-only; nothing you do here changes the source systems.</p>
      </footer>
    </div>
  );
}

function Dashboard({ email, onSignOut }: { email: string; onSignOut: () => void }) {
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const [reports, setReports] = useState<Partial<Record<PeriodKey, Report>>>({});
  const [runs, setRuns] = useState<Run[]>([]);
  const [period, setPeriod] = useState<PeriodKey>('last_30');
  const [issues, setIssues] = useState<{ notices: Issue[]; records: Issue[]; recordTotal: number } | null>(null);
  const [busy, setBusy] = useState<null | 'refresh' | 'custom'>(null);
  const [flash, setFlash] = useState<{ tone: 'ok' | 'caveat'; text: string } | null>(null);
  const [now, setNow] = useState(Date.now());

  const refreshData = useCallback(async () => {
    try {
      const d = await loadLatest();
      setReports((prev) => ({ ...d.reports, custom: prev.custom }));
      setRuns(d.runs);
      setLoad({ state: 'ready' });
    } catch (e: any) {
      setLoad({ state: 'error', message: e.message });
    }
  }, []);

  useEffect(() => {
    refreshData();
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, [refreshData]);

  const report = reports[period];

  useEffect(() => {
    setIssues(null);
    if (!report) return;
    let live = true;
    loadIssues(report.id).then((r) => live && setIssues(r)).catch(() => live && setIssues({ notices: [], records: [], recordTotal: 0 }));
    return () => { live = false; };
  }, [report?.id]);

  const lastGood = runs.find((r) => r.status === 'success' || r.status === 'partial');
  const lastAttempt = runs[0];
  const failedSince = lastAttempt && lastAttempt.status === 'failed' && (!lastGood || lastAttempt.started_at > lastGood.started_at) ? lastAttempt : null;
  const goodAt = lastGood?.finished_at ?? lastGood?.started_at;
  const stale = goodAt ? (now - new Date(goodAt).getTime()) / 3_600_000 > STALE_HOURS : false;

  async function onRefresh() {
    setBusy('refresh'); setFlash(null);
    const r = await requestReport({ action: 'refresh' });
    setBusy(null);
    if (!r.ok) { setFlash({ tone: 'caveat', text: r.message }); return; }
    await refreshData();
    setFlash({ tone: 'ok', text: r.status === 'partial' ? 'Updated, with some parts incomplete: see the data notices.' : 'Updated from all three sources.' });
  }

  async function onCustom(start: string, end: string) {
    setBusy('custom'); setFlash(null);
    const r = await requestReport({ action: 'custom', start, end });
    if (!r.ok) { setBusy(null); setFlash({ tone: 'caveat', text: r.message }); return; }
    try {
      const id = r.report_ids.custom ?? Object.values(r.report_ids)[0];
      if (!id) throw new Error('The workflow finished but returned no report. Try again.');
      const rep = await loadReportById(id);
      setReports((prev) => ({ ...prev, custom: rep }));
      await refreshData();
    } catch (e: any) {
      setFlash({ tone: 'caveat', text: e.message });
    }
    setBusy(null);
  }

  return (
    <div className="page">
      <header className="mast">
        <div className="mast-top">
          <p className="brand"><strong>Koya Talent</strong> Operations bulletin</p>
          <div className="issue" aria-live="polite">
            {goodAt && (
              <p className={stale ? 'stamp caveat' : 'stamp'}>
                {stale && <TriangleAlert aria-hidden size={14} strokeWidth={2} />}
                <span>{stale ? 'Out of date. ' : ''}Issued {issued(goodAt)}</span>
                <span className="muted">{ago(goodAt, now)}</span>
              </p>
            )}
            {WEBHOOK_URL && (
              <button className="btn" onClick={onRefresh} disabled={busy !== null}>
                <RefreshCw aria-hidden size={14} strokeWidth={2} className={busy === 'refresh' ? 'spin' : ''} />
                {busy === 'refresh' ? 'Updating…' : 'Update now'}
              </button>
            )}
            <p className="who">
              <span className="muted">{email}</span>
              <button className="link" onClick={onSignOut}>Sign out</button>
            </p>
          </div>
        </div>
        <nav className="periods" aria-label="Reporting period">
          {PERIODS.map((p) => (
            <button key={p.key} aria-pressed={period === p.key} onClick={() => { setPeriod(p.key); setFlash(null); }}>
              {p.label}
            </button>
          ))}
        </nav>
        <div className="rule" key={`rule-${period}-${report?.id ?? 'none'}`} />
      </header>

      {flash && <p className={`flash ${flash.tone}`} role="status">{flash.text}</p>}
      {failedSince && (
        <p className="flash caveat" role="status">
          The last update attempt ({issued(failedSince.started_at)}) failed. The figures below are from the last good update.
        </p>
      )}

      {period === 'custom' && <CustomForm busy={busy === 'custom'} onSubmit={onCustom} current={reports.custom} />}

      {load.state === 'loading' && <p className="state">Reading the latest bulletin…</p>}
      {load.state === 'error' && (
        <div className="state">
          <p>{load.message}</p>
          {configured && <button className="btn" onClick={() => { setLoad({ state: 'loading' }); refreshData(); }}>Try again</button>}
        </div>
      )}
      {load.state === 'ready' && !report && period !== 'custom' && (
        <p className="state">No report for this period yet. It appears after the reporting workflow has run once.</p>
      )}
      {load.state === 'ready' && report && <Bulletin key={report.id} report={report} issues={issues} />}

      <footer className="foot">
        <p>
          Figures are calculated by code from the Sales sheet, the Airtable project base and the People Ops API, for a
          report date of 30 June 2026. The narrative is written by Claude from those figures, and every number it cites
          is checked against them. Amounts carry no currency. All records are fictional.
        </p>
      </footer>
    </div>
  );
}

function CustomForm({ busy, onSubmit, current }: { busy: boolean; onSubmit: (s: string, e: string) => void; current?: Report }) {
  const [start, setStart] = useState(current?.period_start ?? '2026-04-01');
  const [end, setEnd] = useState(current?.period_end ?? DATA_MAX);
  const invalid = !start || !end || start > end ? 'The start date must be on or before the end date.' : null;
  if (!WEBHOOK_URL) {
    return <p className="state">Custom ranges are built on request by the reporting workflow, which is not connected to this page.</p>;
  }
  return (
    <form className="custom" onSubmit={(e) => { e.preventDefault(); if (!invalid) onSubmit(start, end); }}>
      <label>From<input type="date" value={start} min={DATA_MIN} max={DATA_MAX} required onChange={(e) => setStart(e.target.value)} /></label>
      <label>To<input type="date" value={end} min={DATA_MIN} max={DATA_MAX} required onChange={(e) => setEnd(e.target.value)} /></label>
      <button className="btn solid" type="submit" disabled={busy || !!invalid}>{busy ? 'Building report…' : 'Build report'}</button>
      <p className={invalid ? 'hint caveat' : 'hint'} aria-live="polite">
        {invalid ?? (busy
          ? 'Calculating and writing the narrative. A range not asked for before takes up to a minute.'
          : 'Any range from 1 Jan 2025 to 30 Jun 2026. A range asked for before comes back instantly.')}
      </p>
    </form>
  );
}

function Bulletin({ report, issues }: { report: Report; issues: { notices: Issue[]; records: Issue[]; recordTotal: number } | null }) {
  const m = report.metrics;
  const ins = report.insights;
  const notices = issues?.notices ?? [];

  const smallSample = useMemo(() => {
    const s = new Set<string>();
    for (const n of notices) if (n.issue_type === 'small_sample' && n.affects) n.affects.split(/,\s*/).forEach((k) => s.add(`${n.source}.${k}`));
    return s;
  }, [notices]);
  const partial = notices.find((n) => n.issue_type === 'partial_comparison');
  const unavailable = new Set(notices.filter((n) => n.issue_type === 'source_unavailable').map((n) => n.source));
  const checked = report.verification?.evidence_checked ?? 0;

  return (
    <main className="bulletin">
      <p className="period-line">
        <span>{range(report.period_start, report.period_end)}</span>
        {report.compare_start && <span className="muted">compared with {range(report.compare_start, report.compare_end)}</span>}
      </p>
      {partial && <p className="caveat-line"><TriangleAlert aria-hidden size={14} strokeWidth={2} />{partial.detail}.</p>}

      <section className="synopsis" aria-labelledby="h-synopsis">
        <h2 id="h-synopsis" className="label">General synopsis</h2>
        {ins ? (
          <div className="synopsis-body">
            <p className="synopsis-text">{prose(ins.executive_summary)}</p>
            <div className="synopsis-aside">
              {report.insight_status === 'unverified' ? (
                <p className="check caveat"><TriangleAlert aria-hidden size={14} strokeWidth={2} />Some numbers in this narrative could not be matched to the calculated figures. Rely on the figures below.</p>
              ) : (
                <p className="check"><Check aria-hidden size={14} strokeWidth={2.25} /><span><strong>{checked} cited figures checked</strong> against the calculated metrics. All match.</span></p>
              )}
              <p className="muted">
                Written by {modelName(report.model)} from the calculated figures only.
                {report.insight_status === 'reused' && ' The figures have not changed since it was written, so the same narrative is reused.'}
              </p>
              {notices.length > 0 && <p><a href="#h-notices">{notices.length} data {notices.length === 1 ? 'notice' : 'notices'}</a> affect how far to trust this report.</p>}
            </div>
          </div>
        ) : (
          <p className="synopsis-text muted">The written narrative is unavailable for this report. Every figure below was calculated and is unaffected.</p>
        )}
      </section>

      <section className="areas" aria-label="Department readings">
        {AREAS.map((a) => (
          <Area key={a.dept} area={a} report={report} smallSample={smallSample} down={unavailable.has(a.dept)} notices={notices.filter((n) => n.source === a.dept)} note={ins?.department_notes?.[a.dept]} />
        ))}
      </section>

      <div className="split">
        <section aria-labelledby="h-risks">
          <h2 id="h-risks" className="label">Risks and anomalies</h2>
          {!ins ? <p className="muted">Unavailable for this report.</p>
            : ins.risks.length === 0 ? <p>{ins.no_risks_reason ?? 'No meaningful risks in this period.'}</p>
            : (
              <ol className="risks">
                {ins.risks.map((r, i) => (
                  <li key={i}>
                    <p className="risk-head">
                      <span className={`sev sev-${r.severity}`}>{r.severity}</span>
                      <span className="dept">{deptName(r.department)}</span>
                    </p>
                    <h3>{r.title}</h3>
                    <p>{prose(r.explanation)}</p>
                    {r.evidence.length > 0 && (
                      <dl className="evidence">
                        {r.evidence.map((e, j) => (
                          <div key={j}><dt>{evidenceLabel(e.metric)}</dt><dd>{evidenceValue(e.metric, e.value)}</dd></div>
                        ))}
                      </dl>
                    )}
                  </li>
                ))}
              </ol>
            )}
        </section>
        <section aria-labelledby="h-actions">
          <h2 id="h-actions" className="label">Recommended actions</h2>
          {!ins ? <p className="muted">Unavailable for this report.</p>
            : ins.actions.length === 0 ? <p>No action needed this period.</p>
            : (
              <ol className="actions">
                {ins.actions.map((a, i) => (
                  <li key={i}>
                    <p>{prose(a.action)}</p>
                    <p className="owner"><span>{a.owner}</span><span className="muted">{a.addresses}</span></p>
                  </li>
                ))}
              </ol>
            )}
        </section>
      </div>

      <Breakdowns report={report} />

      <Notices notices={notices} records={issues?.records ?? []} recordTotal={issues?.recordTotal ?? 0} loading={!issues} />
    </main>
  );
}

/** Claude's text may carry bare figures like 34200: add thousands separators, leave years and record IDs alone. */
const prose = (t: string | null | undefined) =>
  (t ?? '').replace(/(?<![\w\-.,])(\d{4,})(?=(\.\d+)?(?![\w\-]))/g, (n) => (n.length === 4 && +n >= 1990 && +n <= 2099 ? n : Number(n).toLocaleString('en-GB')));

const modelName = (m: string | null) => (m ? m.replace(/^claude-/, 'Claude ').replace(/-(\d+)-(\d+)$/, ' $1.$2').replace(/(sonnet|haiku|opus)/, (x) => x[0].toUpperCase() + x.slice(1)) : 'Claude');

const deptName = (d: Dept | 'data' | 'system') =>
  d === 'sales' ? 'Sales' : d === 'projects' ? 'Project Delivery' : d === 'people' ? 'People Ops' : 'Data';

function Area({ area, report, smallSample, down, notices, note }: {
  area: (typeof AREAS)[number]; report: Report; smallSample: Set<string>; down: boolean; notices: Issue[]; note?: string;
}) {
  const values = report.metrics[area.dept] ?? {};
  const valueOf = (d: MetricDef) => values[d.key] ?? (d.alt ? values[d.alt] : undefined);
  const changes = report.metrics._changes?.[area.dept] ?? {};
  const lead = tendency(changes[area.lead.key], area.lead);
  const asOf = report.source_freshness?.[area.dept];
  const flagged = notices.filter((n) => n.issue_type !== 'status_mismatch' || n.affects);
  const visibility = down ? 'poor' : flagged.length ? 'moderate' : 'good';

  return (
    <article className="area" aria-labelledby={`h-${area.dept}`}>
      <h2 id={`h-${area.dept}`} className="area-name">{area.name}</h2>
      <div className="lead">
        <p className="lead-label">{area.lead.label}</p>
        <p className="lead-value">{fmt(values[area.lead.key], area.lead.unit)}</p>
        <Tendency kind={lead.kind} text={lead.text} />
      </div>
      <p className={`visibility ${visibility === 'good' ? '' : 'caveat'}`}>
        <span className="label">Visibility</span>
        <span>
          {visibility === 'good' && 'Good. No data problems affect these figures.'}
          {visibility === 'moderate' && <>Moderate. <a href="#h-notices">{flagged.length} data {flagged.length === 1 ? 'notice' : 'notices'}</a> {flagged.length === 1 ? 'affects' : 'affect'} these figures.</>}
          {visibility === 'poor' && `Poor. ${area.source} could not be read; showing the copy saved ${asOf ? issued(asOf) : 'earlier'}.`}
        </span>
      </p>
      <table className="readings">
        <colgroup><col /><col className="c-val" /><col className="c-tend" /></colgroup>
        <caption className="sr">{area.name} figures for the period</caption>
        <thead className="sr"><tr><th scope="col">Measure</th><th scope="col">Reading</th><th scope="col">Tendency</th></tr></thead>
        <tbody>
          {area.rows.map((def) => <Row key={def.key} def={def} value={valueOf(def)} change={changes[def.key] ?? (def.alt ? changes[def.alt] : undefined)} small={smallSample.has(`${area.dept}.${def.key}`)} />)}
        </tbody>
      </table>
      <div className="outlook">
        <h3 className="label">Outlook</h3>
        <p>{note ? prose(note) : 'No written outlook for this report.'}</p>
      </div>
    </article>
  );
}

function Row({ def, value, change, small }: { def: MetricDef; value: unknown; change?: any; small: boolean }) {
  const t = tendency(change, def);
  return (
    <tr>
      <th scope="row">{def.label}{small && <span className="tag">small sample</span>}</th>
      <td className="num">{fmt(value, def.unit, def.key === 'budget_variance')}</td>
      <td><Tendency kind={t.kind} text={t.text} /></td>
    </tr>
  );
}

function Tendency({ kind, text }: { kind: TendencyKind; text: string }) {
  const Icon = kind === 'rising' ? ArrowUpRight : kind === 'falling' ? ArrowDownRight : kind === 'steady' ? ArrowRight : kind === 'snapshot' ? Clock : Minus;
  return <span className={`tend tend-${kind}`}><Icon aria-hidden size={13} strokeWidth={2} />{text}</span>;
}

function Bars({ title, rows, unit }: { title: string; rows: [string, number][]; unit: 'count' | 'amount' }) {
  const max = Math.max(1, ...rows.map(([, v]) => v));
  return (
    <figure className="bars">
      <figcaption className="label">{title}</figcaption>
      {rows.length === 0 ? <p className="muted">Nothing recorded in this period.</p> : (
        <table>
          <tbody>
            {rows.map(([k, v]) => (
              <tr key={k}>
                <th scope="row">{k}</th>
                <td className="bar-cell"><span className="bar" style={{ width: `${(v / max) * 100}%` }} /></td>
                <td className="num">{fmt(v, unit)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </figure>
  );
}

function Breakdowns({ report }: { report: Report }) {
  const s = report.metrics.sales ?? {};
  const p = report.metrics.projects ?? {};
  const h = report.metrics.people ?? {};
  const sorted = (o: Record<string, number> | undefined) => Object.entries(o ?? {}).sort((a, b) => b[1] - a[1]) as [string, number][];
  const teams = Object.entries((p.delivery_load_by_team ?? {}) as Record<string, any>).sort((a, b) => b[1].active - a[1].active);
  const exits = (h.exits_by_department ?? {}) as Record<string, number>;

  return (
    <section className="breakdowns" aria-labelledby="h-break">
      <h2 id="h-break" className="label">Breakdowns</h2>
      <div className="break-grid">
        <Bars title="Revenue won by lead source" rows={sorted(s.revenue_by_lead_source)} unit="amount" />
        <figure className="bars">
          <figcaption className="label">Delivery load by team</figcaption>
          <div className="scroll"><table className="teams">
            <thead><tr><th scope="col">Team</th><th scope="col">Active</th><th scope="col">Done</th><th scope="col">Late</th><th scope="col">Over budget</th><th scope="col">Blocked today</th></tr></thead>
            <tbody>
              {teams.map(([team, t]) => (
                <tr key={team}><th scope="row">{team}</th><td className="num" data-label="Active">{t.active}</td><td className="num" data-label="Done">{t.completed}</td><td className="num" data-label="Late">{t.late}</td><td className="num" data-label="Over budget">{t.over_budget}</td><td className="num" data-label="Blocked today">{t.blocked_now}</td></tr>
              ))}
            </tbody>
          </table></div>
        </figure>
        <figure className="bars">
          <figcaption className="label">Headcount by department, period end</figcaption>
          <table>
            <tbody>
              {sorted(h.headcount_by_department).map(([d, v]) => {
                const max = Math.max(1, ...Object.values((h.headcount_by_department ?? {}) as Record<string, number>));
                return (
                  <tr key={d}>
                    <th scope="row">{d}</th>
                    <td className="bar-cell"><span className="bar" style={{ width: `${(v / max) * 100}%` }} /></td>
                    <td className="num">{v}</td>
                    <td className="num exits">{exits[d] ? `${exits[d]} ${exits[d] === 1 ? 'exit' : 'exits'}` : ''}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </figure>
      </div>
    </section>
  );
}

function Notices({ notices, records, recordTotal, loading }: { notices: Issue[]; records: Issue[]; recordTotal: number; loading: boolean }) {
  const order: (Dept | 'system')[] = ['system', 'sales', 'projects', 'people'];
  const shown = [...notices].sort((a, b) => order.indexOf(a.source) - order.indexOf(b.source));
  return (
    <section className="notices" aria-labelledby="h-notices">
      <h2 id="h-notices" className="label">Data notices</h2>
      {loading ? <p className="muted">Reading data notices…</p> : shown.length === 0 ? (
        <p>No data problems affect this report.</p>
      ) : (
        <ul>
          {shown.map((n) => (
            <li key={n.id}>
              <span className="src">{deptName(n.source)}</span>
              <span>{n.detail}.{n.affects && n.issue_type !== 'small_sample' && <span className="muted"> Affects: {n.affects.replace(/_/g, ' ')}.</span>}</span>
            </li>
          ))}
        </ul>
      )}
      {records.length > 0 && (
        <details className="records">
          <summary>Records with problems in the source data ({recordTotal.toLocaleString("en-GB")})</summary>
          <table>
            <thead><tr><th scope="col">Source</th><th scope="col">Record</th><th scope="col">Problem</th></tr></thead>
            <tbody>
              {records.map((r) => <tr key={r.id}><td>{deptName(r.source)}</td><td className="num">{r.record_id}</td><td>{r.detail}</td></tr>)}
            </tbody>
          </table>
          {recordTotal > records.length && (
            <p className="muted records-more">
              Showing the first {records.length.toLocaleString("en-GB")} of {recordTotal.toLocaleString("en-GB")}. The full list is kept in the reporting database.
            </p>
          )}
        </details>
      )}
    </section>
  );
}
