import { createClient, type Session } from '@supabase/supabase-js';

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined;
export const WEBHOOK_URL = (import.meta.env.VITE_N8N_WEBHOOK_URL as string | undefined) || '';

export const configured = Boolean(url && key && !url.startsWith('PASTE'));
// The session is kept in this browser so a viewer stays signed in; the token refreshes itself.
const supabase = configured ? createClient(url!, key!, { auth: { persistSession: true, autoRefreshToken: true } }) : null;

// ── Sign-in. There is no sign-up: accounts are created by the admin in Supabase. ──
export async function currentSession(): Promise<Session | null> {
  if (!supabase) return null;
  const { data } = await supabase.auth.getSession();
  return data.session;
}

export function onSessionChange(cb: (s: Session | null) => void): () => void {
  if (!supabase) return () => {};
  const { data } = supabase.auth.onAuthStateChange((_event, s) => cb(s));
  return () => data.subscription.unsubscribe();
}

export async function signIn(email: string, password: string): Promise<string | null> {
  const db = need();
  const { error } = await db.auth.signInWithPassword({ email: email.trim(), password });
  if (!error) return null;
  if (/invalid login credentials/i.test(error.message)) return 'That email and password do not match an account.';
  if (/rate|too many/i.test(error.message)) return 'Too many attempts. Wait a few minutes and try again.';
  return `Could not sign in: ${error.message}`;
}

export async function signOut(): Promise<void> {
  if (supabase) await supabase.auth.signOut();
}

/** Signed in is not enough: the email must also be on the approved-viewers list. */
export async function isApprovedViewer(): Promise<boolean> {
  const db = need();
  const { data, error } = await db.rpc('check_viewer');
  if (error) throw new Error(`Could not check your access: ${error.message}`);
  return Boolean((data as any)?.viewer);
}

export type PeriodKey = 'last_30' | 'last_90' | 'ytd' | 'custom';
export type Dept = 'sales' | 'projects' | 'people';

export interface Change { change: number | null; current: number | null; previous: number | null; change_pct: number | null }
export interface Metrics {
  sales: Record<string, any>;
  projects: Record<string, any>;
  people: Record<string, any>;
  _period?: { days: number; label: string; compare_basis: string };
  _changes?: Partial<Record<Dept, Record<string, Change>>>;
}
export interface Evidence { metric: string; value: number | string }
export interface Insights {
  executive_summary: string;
  risks: { title: string; department: Dept | 'data'; severity: 'high' | 'medium' | 'low'; explanation: string; evidence: Evidence[] }[];
  no_risks_reason: string | null;
  actions: { action: string; owner: string; addresses: string }[];
  data_quality_warnings: { issue: string; impact: string }[];
  department_notes: Partial<Record<Dept, string>>;
}
export interface Verification { evidence_checked?: number; unmatched_numbers?: unknown[]; evidence_mismatches?: unknown[] }

export interface Report {
  id: string;
  run_id?: string;
  period_key: PeriodKey;
  period_start: string;
  period_end: string;
  compare_start: string | null;
  compare_end: string | null;
  metrics: Metrics;
  source_freshness: Partial<Record<Dept, string>> | null;
  insight_status: 'ok' | 'reused' | 'unverified' | 'unavailable';
  insights: Insights | null;
  verification: Verification | null;
  model: string | null;
  created_at: string;
}

export interface Issue {
  id: string;
  report_id: string | null;
  source: Dept | 'system';
  issue_type: string;
  field: string | null;
  record_id: string | null;
  detail: string;
  affects: string | null;
}

export interface Run {
  id: string;
  status: 'running' | 'success' | 'partial' | 'failed';
  trigger: string;
  started_at: string;
  finished_at: string | null;
  error: string | null;
}

function need() {
  if (!supabase) throw new Error('The dashboard is not connected to its database. Set the Supabase URL and publishable key.');
  return supabase;
}

export async function loadLatest(): Promise<{ reports: Partial<Record<PeriodKey, Report>>; runs: Run[] }> {
  const db = need();
  const [rep, runs] = await Promise.all([
    db.from('latest_reports').select('*'),
    db.from('runs').select('id,status,trigger,started_at,finished_at,error').order('started_at', { ascending: false }).limit(10),
  ]);
  if (rep.error) throw new Error(`Could not read reports: ${rep.error.message}`);
  if (runs.error) throw new Error(`Could not read run history: ${runs.error.message}`);
  const reports: Partial<Record<PeriodKey, Report>> = {};
  for (const r of rep.data as Report[]) reports[r.period_key] = r;
  return { reports, runs: runs.data as Run[] };
}

/** Report-level warnings for one report, plus the CURRENT record-level problems (kept as one list per source). */
export const RECORD_LIST_LIMIT = 200;
export async function loadIssues(reportId: string): Promise<{ notices: Issue[]; records: Issue[]; recordTotal: number }> {
  const db = need();
  const [notices, records] = await Promise.all([
    db.from('data_quality_issues').select('*').eq('report_id', reportId),
    // Capped, with the true total, so a large source never truncates the list silently (Supabase stops at 1,000 rows)
    db.from('data_quality_issues').select('*', { count: 'exact' }).is('report_id', null)
      .order('source').order('record_id').range(0, RECORD_LIST_LIMIT - 1),
  ]);
  if (notices.error || records.error) throw new Error('Could not read data notices.');
  return { notices: notices.data as Issue[], records: records.data as Issue[], recordTotal: records.count ?? records.data.length };
}

export async function loadReportById(id: string): Promise<Report> {
  const db = need();
  const { data, error } = await db.from('reports').select('*, insight:insights(content, verification, model)').eq('id', id).single();
  if (error) throw new Error(`Could not read the custom report: ${error.message}`);
  const { insight, ...rest } = data as any;
  return { ...rest, insights: insight?.content ?? null, verification: insight?.verification ?? null, model: insight?.model ?? null } as Report;
}

export type RequestResult = { ok: true; report_ids: Record<string, string>; status: string } | { ok: false; message: string };

/** Ask the n8n workflow to rebuild reports. Long-running: a custom report with a fresh Claude call takes up to a minute. */
export async function requestReport(body: { action: 'refresh' } | { action: 'custom'; start: string; end: string }): Promise<RequestResult> {
  if (!WEBHOOK_URL) return { ok: false, message: 'Refreshing from here is switched off: no workflow address is configured.' };
  const session = await currentSession();
  if (!session) return { ok: false, message: 'Your session has ended. Sign in again to update the bulletin.' };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 150_000);
  try {
    const res = await fetch(WEBHOOK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // Sent in the body, not a header: the workflow checks it with Supabase before doing any work.
      body: JSON.stringify({ ...body, access_token: session.access_token }),
      signal: ctrl.signal,
    });
    let json: any = null;
    try { json = await res.json(); } catch { /* not JSON */ }
    if (!res.ok || !json?.ok) {
      const msg = json?.message || (res.status === 404
        ? 'The reporting workflow is not switched on in n8n.'
        : `The reporting workflow answered with an error (${res.status}).`);
      return { ok: false, message: msg };
    }
    return { ok: true, report_ids: json.report_ids ?? {}, status: json.status ?? 'success' };
  } catch (e: any) {
    return { ok: false, message: e?.name === 'AbortError'
      ? 'The workflow took longer than two and a half minutes. It may still finish: reload the page in a minute.'
      : 'Could not reach the reporting workflow. Check your connection and try again.' };
  } finally {
    clearTimeout(timer);
  }
}
