import type { Change, Dept } from './data';

export type Unit = 'count' | 'amount' | 'pct' | 'days' | 'ratio';

export interface MetricDef {
  key: string;
  label: string;
  unit: Unit;
  /** Status today only: no comparison can be made honestly. */
  snapshot?: boolean;
  /** Older name of the same metric in reports saved before a rename. */
  alt?: string;
}

export const AREAS: { dept: Dept; name: string; source: string; lead: MetricDef; rows: MetricDef[] }[] = [
  {
    dept: 'sales',
    name: 'Sales',
    source: 'Google Sheet',
    lead: { key: 'revenue_won', label: 'Revenue won', unit: 'amount' },
    rows: [
      { key: 'total_leads', label: 'Total leads', unit: 'count' },
      { key: 'closed_won_deals', label: 'Closed won deals', unit: 'count' },
      { key: 'closed_lost_deals', label: 'Closed lost deals', unit: 'count' },
      { key: 'win_rate_pct', label: 'Win rate', unit: 'pct' },
      { key: 'pipeline_value', label: 'Pipeline value', unit: 'amount' },
      { key: 'marketing_spend', label: 'Marketing spend', unit: 'amount' },
      { key: 'cost_per_lead', label: 'Cost per lead', unit: 'amount' },
      { key: 'revenue_per_unit_of_spend', alt: 'revenue_per_marketing_pound', label: 'Revenue per 1 spent', unit: 'ratio' },
    ],
  },
  {
    dept: 'projects',
    name: 'Project Delivery',
    source: 'Airtable',
    lead: { key: 'active_projects', label: 'Active projects', unit: 'count' },
    rows: [
      { key: 'completed_projects', label: 'Completed', unit: 'count' },
      { key: 'on_time_completion_rate_pct', label: 'On time', unit: 'pct' },
      { key: 'average_delay_days', label: 'Average delay (late)', unit: 'days' },
      { key: 'budget_variance', label: 'Budget variance', unit: 'amount' },
      { key: 'over_budget_projects', label: 'Over budget', unit: 'count' },
      { key: 'blocked_projects_now', label: 'Blocked today', unit: 'count', snapshot: true },
      { key: 'open_projects_overdue', label: 'Overdue today', unit: 'count', snapshot: true },
    ],
  },
  {
    dept: 'people',
    name: 'People Ops',
    source: 'People Ops API',
    lead: { key: 'active_headcount', label: 'Active headcount at period end', unit: 'count' },
    rows: [
      { key: 'applications', label: 'Applications', unit: 'count' },
      { key: 'offers_accepted', label: 'Offers accepted', unit: 'count' },
      { key: 'new_hires', label: 'New hires', unit: 'count' },
      { key: 'exits', label: 'Exits', unit: 'count' },
      { key: 'attrition_rate_pct', label: 'Attrition rate', unit: 'pct' },
      { key: 'time_to_hire_days', label: 'Time to hire', unit: 'days' },
      { key: 'offer_acceptance_time_days', label: 'Offer acceptance', unit: 'days' },
    ],
  },
];

const whole = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 0 });
const oneDp = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 1 });
const twoDp = new Intl.NumberFormat('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function fmt(v: unknown, unit: Unit, signed = false): string {
  if (v === null || v === undefined || v === '' || Number.isNaN(Number(v))) return '—';
  const n = Number(v);
  const sign = signed && n > 0 ? '+' : '';
  const minus = n < 0 ? '−' : '';
  const a = Math.abs(n);
  switch (unit) {
    case 'amount': return `${signed ? sign : ''}${minus}${a >= 1000 || Number.isInteger(a) ? whole.format(a) : twoDp.format(a)}`;
    case 'pct': return `${sign}${minus}${oneDp.format(a)}%`;
    case 'days': return `${sign}${minus}${oneDp.format(a)} ${a === 1 ? 'day' : 'days'}`;
    case 'ratio': return `${sign}${minus}${twoDp.format(a)}`;
    default: return `${sign}${minus}${whole.format(a)}`;
  }
}

export type TendencyKind = 'rising' | 'falling' | 'steady' | 'none' | 'snapshot';

/** Plain-language tendency. Within 5% counts as steady; rates move in points, not percent. */
export function tendency(c: Change | undefined, def: MetricDef): { kind: TendencyKind; text: string } {
  if (def.snapshot) return { kind: 'snapshot', text: 'Today only' };
  if (!c || c.change === null || c.previous === null || c.current === null) return { kind: 'none', text: 'No comparison' };
  if (c.change === 0) return { kind: 'steady', text: 'No change' };
  if (def.unit === 'pct') {
    const pts = `${oneDp.format(Math.abs(c.change))} pts`;
    if (Math.abs(c.change) < 2) return { kind: 'steady', text: `Steady ${c.change > 0 ? '+' : '−'}${pts}` };
    return { kind: c.change > 0 ? 'rising' : 'falling', text: `${c.change > 0 ? 'Up' : 'Down'} ${pts}` };
  }
  // A percentage of zero or of a value that changed sign means nothing: say where it came from instead.
  if (c.change_pct === null || c.previous <= 0 || (c.current < 0) !== (c.previous < 0)) {
    return { kind: c.change > 0 ? 'rising' : 'falling', text: `${c.change > 0 ? 'Up' : 'Down'} from ${fmt(c.previous, def.unit)}` };
  }
  const pct = `${oneDp.format(Math.abs(c.change_pct))}%`;
  if (Math.abs(c.change_pct) < 5) return { kind: 'steady', text: `Steady ${c.change > 0 ? '+' : '−'}${pct}` };
  return { kind: c.change > 0 ? 'rising' : 'falling', text: `${c.change > 0 ? 'Up' : 'Down'} ${pct}` };
}

const dateFmt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const dayMonth = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

export function range(start: string | null, end: string | null): string {
  if (!start || !end) return '';
  const s = new Date(`${start}T00:00:00Z`);
  const e = new Date(`${end}T00:00:00Z`);
  const sameYear = s.getUTCFullYear() === e.getUTCFullYear();
  return `${sameYear ? dayMonth.format(s) : dateFmt.format(s)} – ${dateFmt.format(e)}`;
}

const stamp = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
export const issued = (iso: string) => stamp.format(new Date(iso));

export function ago(iso: string, now = Date.now()): string {
  const mins = Math.max(0, Math.round((now - new Date(iso).getTime()) / 60000));
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const h = Math.round(mins / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}

/** Turn a metric path from Claude's evidence into words a reader recognises. */
/** Claude cites raw values; format them by what the metric path says they are. */
export function evidenceValue(path: string, v: number | string): string {
  if (typeof v !== 'number') return v;
  if (/pct|rate/.test(path)) return fmt(v, 'pct', path.startsWith('changes.'));
  if (/days/.test(path) && !Number.isInteger(v)) return fmt(v, 'days');
  return Number.isInteger(v) ? fmt(v, 'count') : fmt(v, 'ratio');
}

export function evidenceLabel(path: string): string {
  const parts = path.replace(/^changes\./, 'change in ').split('.');
  const last = parts[parts.length - 1];
  const all = AREAS.flatMap((a) => [a.lead, ...a.rows]);
  const known = all.find((d) => d.key === last || d.alt === last);
  const base = known?.label ?? last.replace(/_pct$/, ' %').replace(/_/g, ' ');
  if (path.startsWith('changes.')) {
    const metric = all.find((d) => d.key === parts[parts.length - 2] || d.alt === parts[parts.length - 2]);
    return `${metric?.label ?? parts[parts.length - 2].replace(/_/g, ' ')}, ${last === 'change_pct' ? '% change' : 'change'}`;
  }
  const team = path.match(/delivery_load_by_team\.([^.]+)\./);
  if (team) return `${team[1]}: ${base}`;
  return base.charAt(0).toUpperCase() + base.slice(1);
}
