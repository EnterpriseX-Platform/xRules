// Dashboard types shared by the list, the builder and every screen that embeds a dashboard (simulation results,
// Monitor). Ported from Case-Management's dashboards; the numbers come from POST /platform/dashboards/query.
export type Rule = { field: string; op: string; value?: any };
export type Measure = { label: string; agg: string; field?: string; where?: Rule[] };
export type Pos = { x: number; y: number; w: number; h: number };
export type Widget = {
  id?: string; type: string; title: string; measures?: Measure[]; groupBy?: string; splitBy?: string; where?: Rule[]; chart?: string; limit?: number;
  text?: string; compare?: boolean; bins?: number; pos?: Pos; minVersions?: number; maxVersions?: number; vs?: number;
};
export type DashVar = { name: string; label?: string; type: string; field?: string; options?: string[]; multi?: boolean; includeAll?: boolean; default?: string[]; hidden?: boolean };
export type Annotation = { name: string; action: string; hidden?: boolean };
export type Report = { enabled: boolean; every: 'daily' | 'weekly' | 'monthly'; at?: string; weekday?: number; day?: number; lastSent?: string };
export type SourceKind = 'simulation' | 'decisions' | 'rollups' | 'outcomes' | 'tests' | 'changes';
export type Source = { kind: SourceKind; runId?: string; compareRunId?: string; topicId?: string };
export type Calc = { name: string; expr: string };
export type Dash = {
  id?: string; name: string; owner?: string; shared?: boolean; template?: boolean; starter?: boolean; topicId?: string | null; source: Source; tags?: string[]; pins?: { nav?: boolean; home?: boolean };
  widgets: Widget[]; where?: Rule[]; from?: string; to?: string; refresh?: number; variables?: DashVar[]; annotations?: Annotation[]; report?: Report; calc?: Calc[]; updatedAt?: string; for?: string;
};
export type Result = { columns: string[]; rows: (string | number | null)[][]; note?: string; hidden?: boolean };
export type Field = { value: string; label: string; type: 'num' | 'text' | 'time' | 'bool'; group?: string };

export const SOURCES: { value: SourceKind; label: string }[] = [
  { value: 'decisions', label: 'Live decisions' }, { value: 'rollups', label: 'Hourly rollups (Monitor)' }, { value: 'outcomes', label: 'Outcomes (good or bad)' },
  { value: 'tests', label: 'Test runs' }, { value: 'changes', label: 'Releases, approvals and changes' }, { value: 'simulation', label: 'Simulation results' },
];
export const WIDGET_TYPES = [
  { value: 'figures', label: 'Key figures' }, { value: 'chart', label: 'Bar or line chart' }, { value: 'hist', label: 'Histogram' }, { value: 'pivot', label: 'Pivot (rows × columns)' },
  { value: 'table', label: 'Table' }, { value: 'swap', label: 'Swap matrix', sim: true }, { value: 'dist', label: 'Distribution, each version', sim: true },
  { value: 'stream', label: 'Decision stream', live: true }, { value: 'text', label: 'Text' },
];
export const AGGS = [
  { value: 'count', label: 'Count' }, { value: 'sum', label: 'Sum' }, { value: 'avg', label: 'Average' }, { value: 'rate', label: 'Rate (share that is yes)' },
  { value: 'median', label: 'Median' }, { value: 'p90', label: '90th percentile' }, { value: 'p95', label: '95th percentile' }, { value: 'min', label: 'Minimum' }, { value: 'max', label: 'Maximum' },
];
export const OPS = [
  { value: 'eq', label: '=' }, { value: 'ne', label: '≠' }, { value: 'gt', label: '>' }, { value: 'gte', label: '≥' }, { value: 'lt', label: '<' }, { value: 'lte', label: '≤' },
  { value: 'in', label: 'is one of' }, { value: 'between', label: 'between' }, { value: 'contains', label: 'contains' }, { value: 'filled', label: 'is filled' }, { value: 'empty', label: 'is empty' },
];
export function blankDashboard(source: Source): Dash { return { name: 'New dashboard', source, widgets: [], from: source.kind === 'simulation' ? undefined : 'now-24h', to: 'now' }; }
