'use client';
// Step types for the pipeline editor (data flows and decision flows).
import {
  Clock, Database, Shuffle, Filter, Combine, ShieldCheck, Layers, BellRing,
  LogIn, Search, FileCheck2, FileCode2, CheckCheck, GitBranch, Split, Merge, Wand2, LogOut, Globe,
  ArrowDownToLine, ArrowUpFromLine, Workflow, Webhook, Hand, KeyRound, List, ListFilter, Gauge, ArrowDownWideNarrow, Coins, Boxes, Route, ScrollText, Signpost, Cpu, Calculator, PenLine, DatabaseZap, BrainCircuit, ShieldAlert, Repeat, Sigma, Timer, Octagon, Table, ArrowDownUp, HardDrive, UserCheck,
} from 'lucide-react';

export type FlowKindName = 'data' | 'decision' | 'integration' | 'api' | 'trigger';

export interface StepMeta {
  kind: string;            // node.type
  label: string;           // KIND caption on the card
  title: string;           // default title
  icon: any;
  tile: string;            // icon tile background
  ink: string;             // icon colour
  locked?: boolean;        // first/last step: cannot be removed
  end?: boolean;           // last step: no out port
  group: string;
  flows: FlowKindName[];
  sub?: (d: any) => string | undefined;
}

const short = (s: any, n = 28) => (s == null ? undefined : String(s).length > n ? String(s).slice(0, n) + '…' : String(s));

export const STEPS: StepMeta[] = [
  // ---- Data flow
  { kind: 'trigger',  label: 'TRIGGER',   title: 'Schedule',       icon: Clock,       tile: '#161616', ink: '#ffffff', locked: true, group: 'Start',     flows: ['data'], sub: d => d?.cron || 'manual' },
  { kind: 'source',   label: 'SOURCE',    title: 'Source',         icon: Database,    tile: '#d0e2ff', ink: '#0043ce', group: 'Source',    flows: ['data'], sub: d => d?.connection ? `${d.connection} · ${d.sql ? 'SQL' : d.path ? 'HTTP' : ''}` : d?.file ? 'file' : undefined },
  { kind: 'map',      label: 'TRANSFORM', title: 'Map fields',     icon: Shuffle,     tile: '#e8daff', ink: '#6929c4', group: 'Transform', flows: ['data'], sub: d => d?.fields ? `${Object.keys(d.fields).length} fields` : undefined },
  { kind: 'filter',   label: 'TRANSFORM', title: 'Filter',         icon: Filter,      tile: '#e8daff', ink: '#6929c4', group: 'Transform', flows: ['data'], sub: d => short(d?.expression) },
  { kind: 'join',     label: 'TRANSFORM', title: 'Join data set',  icon: Combine,     tile: '#e8daff', ink: '#6929c4', group: 'Transform', flows: ['data'], sub: d => d?.dataset },
  { kind: 'quality',  label: 'QUALITY',   title: 'Quality checks', icon: ShieldCheck, tile: '#ffd8bd', ink: '#8a3800', group: 'Quality',   flows: ['data'], sub: d => `${(d?.checks || []).length} checks` },
  { kind: 'write',    label: 'TARGET',    title: 'Write data set', icon: Layers,      tile: '#a7f0ba', ink: '#0e6027', group: 'Target',    flows: ['data'], sub: d => d?.dataset },
  { kind: 'notify',   label: 'NOTIFY',    title: 'Notify / webhook', icon: BellRing,  tile: '#ffd7d9', ink: '#a2191f', group: 'Target',    flows: ['data'], sub: d => short(d?.url) },
  // ---- REST API operation
  { kind: 'apiInput',    label: 'API INPUT',    title: 'API input',     icon: ArrowDownToLine, tile: '#161616', ink: '#ffffff', locked: true, group: 'Input / Output', flows: ['api'], sub: d => d?.api || d?.basePath },
  { kind: 'apiResponse', label: 'API RESPONSE', title: 'API response',  icon: ArrowUpFromLine, tile: '#e0e0e0', ink: '#161616', end: true, group: 'Input / Output', flows: ['api'], sub: d => `${d?.status ?? 200}${d?.from ? ` · ${d.from}` : ''}` },
  { kind: 'topicCall',   label: 'PRODUCT DECISION', title: 'Product decision', icon: Boxes, tile: '#e8daff', ink: '#6929c4', group: 'Decision', flows: ['api', 'trigger'],
    sub: d => [d?.steps != null ? `${d.steps} steps` : undefined, d?.release ? `release ${d.release}` : undefined].filter(Boolean).join(' · ') || d?.topicName },
  { kind: 'decisionEngine', label: 'DECISION ENGINE', title: 'Decision engine', icon: Cpu, tile: '#d0e2ff', ink: '#0043ce', group: 'Decide', flows: ['api', 'trigger', 'decision', 'integration'],
    sub: d => d?.mode === 'rules' ? `${(d?.rules || []).length} rules` : d?.mode === 'scorecard' ? (d?.rules?.[0] || 'scorecard') : d?.topicName || (d?.topicId ? 'product' : undefined) },
  { kind: 'condition', label: 'CONDITION', title: 'Condition', icon: Signpost, tile: '#ffd8bd', ink: '#8a3800', group: 'Decide', flows: ['api', 'trigger', 'decision', 'integration'],
    sub: d => `${(d?.branches || []).length} branches · otherwise` },
  { kind: 'scorecard', label: 'SCORECARD', title: 'Scorecard', icon: Gauge, tile: '#e8daff', ink: '#6929c4', group: 'Decide', flows: ['api', 'trigger', 'decision', 'integration'], sub: d => d?.rule ? String(d.rule).split('/').pop() : undefined },
  { kind: 'model', label: 'MODEL', title: 'Model', icon: BrainCircuit, tile: '#e8daff', ink: '#6929c4', group: 'Decide', flows: ['api', 'trigger', 'decision', 'integration'], sub: d => d?.model },
  { kind: 'nextBestOffer', label: 'NEXT BEST OFFER', title: 'Next best offer', icon: ArrowDownWideNarrow, tile: '#e8daff', ink: '#6929c4', group: 'Decide', flows: ['api', 'trigger', 'decision', 'integration'], sub: d => d?.setName || undefined },
  { kind: 'split', label: 'SPLIT', title: 'Champion / challenger', icon: Split, tile: '#ffd8bd', ink: '#8a3800', group: 'Decide', flows: ['api', 'trigger', 'decision', 'integration'], sub: d => `${d?.percent ?? 10}% challenger` },
  { kind: 'calculation', label: 'CALCULATION', title: 'Calculation', icon: Calculator, tile: '#e8daff', ink: '#6929c4', group: 'Data', flows: ['api', 'trigger', 'decision', 'integration'], sub: d => (d?.items || []).filter((x: any) => x?.name).map((x: any) => x.name).join(', ') || undefined },
  { kind: 'setvalues', label: 'SET VALUES', title: 'Set values', icon: PenLine, tile: '#e8daff', ink: '#6929c4', group: 'Data', flows: ['api', 'trigger', 'decision', 'integration'], sub: d => `${(d?.fields || []).length} fields` },
  { kind: 'dblookup', label: 'DATA LOOKUP', title: 'Database lookup', icon: Database, tile: '#a7f0ba', ink: '#0e6027', group: 'Data', flows: ['api', 'trigger', 'decision', 'integration'], sub: d => d?.connection },
  { kind: 'dbwrite', label: 'WRITE', title: 'Write to database', icon: DatabaseZap, tile: '#a7f0ba', ink: '#0e6027', group: 'Data', flows: ['api', 'trigger', 'decision', 'integration'], sub: d => d?.table },
  { kind: 'routeProduct', label: 'ROUTE BY PRODUCT', title: 'Route by product', icon: Route, tile: '#e8daff', ink: '#6929c4', group: 'Decision', flows: ['api'], sub: d => d?.products ? `${d.products} products` : 'every product' },
  { kind: 'validate',    label: 'VALIDATE',     title: 'Check request', icon: ShieldCheck, tile: '#ffd8bd', ink: '#8a3800', group: 'Decision', flows: ['api'], sub: () => "product's contract" },
  { kind: 'decisionLog', label: 'DECISION LOG', title: 'Decision log',  icon: ScrollText, tile: '#e0e0e0', ink: '#161616', group: 'Decision', flows: ['api', 'trigger'], sub: d => d?.webhook ? 'log · webhook' : 'audit log' },
  // ---- Trigger
  { kind: 'trigger',     label: 'TRIGGER',      title: 'Trigger',       icon: Clock,     tile: '#161616', ink: '#ffffff', locked: true, group: 'Start', flows: ['trigger'],
    sub: d => d?.type === 'webhook' ? 'Webhook' : d?.type === 'manual' ? 'Manual' : d?.cron ? `Schedule ${d.cron}` : 'Schedule' },
  // ---- shared by API / Trigger / Decision
  { kind: 'callDecisionFlow', label: 'DECISION', title: 'Sub-flow', icon: Workflow, tile: '#d0e2ff', ink: '#0043ce', group: 'Decision', flows: ['api', 'trigger'], sub: d => d?.flow },
  { kind: 'lookup',      label: 'LOOKUP',       title: 'Data set lookup',  icon: Search,    tile: '#a7f0ba', ink: '#0e6027', group: 'Decision', flows: ['api', 'trigger'], sub: d => d?.dataset },
  // ---- Decision / Integration Flow
  { kind: 'input',     label: 'TRIGGER',    title: 'API call',      icon: LogIn,       tile: '#161616', ink: '#ffffff', locked: true, group: 'Start', flows: ['decision', 'integration'], sub: () => 'REST · API key' },
  { kind: 'enrich',    label: 'ENRICH',     title: 'Enrichment',    icon: Search,      tile: '#a7f0ba', ink: '#0e6027', group: 'Data',  flows: ['decision', 'integration'], sub: d => d?.dataset },
  { kind: 'filecheck', label: 'FILE CHECK', title: 'File check',    icon: FileCheck2,  tile: '#a7f0ba', ink: '#0e6027', group: 'Data',  flows: ['decision', 'integration'], sub: d => d?.ruleCode || 'templates' },
  { kind: 'http',      label: 'CALL API',   title: 'Call API',     icon: Globe,       tile: '#d0e2ff', ink: '#0043ce', group: 'Data',  flows: ['decision', 'integration', 'api', 'trigger'], sub: d => short(d?.connection ? `${d.connection} ${d.url || ''}`.trim() : d?.url) },
  { kind: 'ruleCall',  label: 'RULE',       title: 'Rule',          icon: FileCode2,   tile: '#d0e2ff', ink: '#0043ce', group: 'Logic', flows: ['decision', 'integration', 'api', 'trigger'], sub: d => d?.ruleCode || d?.ruleSlug },
  { kind: 'parallel',  label: 'PARALLEL',   title: 'Run together',  icon: Split,       tile: '#e8daff', ink: '#6929c4', group: 'Flow', flows: ['api', 'trigger', 'decision', 'integration'], sub: d => d?.limit ? `at most ${d.limit} at once` : 'every line at once' },
  { kind: 'join',      label: 'JOIN',       title: 'Join',          icon: Merge,       tile: '#e8daff', ink: '#6929c4', group: 'Flow', flows: ['api', 'trigger', 'decision', 'integration'],
    sub: d => `${d?.wait === 'any' ? 'first answer' : d?.wait === 'first' ? `first ${d?.n || 1}` : 'wait for all'} · ${d?.strategy === 'first' ? 'fastest' : d?.strategy === 'priority' ? 'by priority' : 'combine'}` },
  { kind: 'foreach',   label: 'FOR EACH',   title: 'For each',      icon: Repeat,      tile: '#e8daff', ink: '#6929c4', group: 'Flow', flows: ['api', 'trigger', 'decision', 'integration'], sub: d => d?.list ? `each of ${String(d.list).replace(/^input\.body\./, '')}` : undefined },
  { kind: 'aggregate', label: 'AGGREGATE',  title: 'Aggregate',     icon: Sigma,       tile: '#e8daff', ink: '#6929c4', group: 'Flow', flows: ['api', 'trigger', 'decision', 'integration'], sub: d => (d?.measures || []).map((m: any) => m?.name).filter(Boolean).join(', ') || undefined },
  { kind: 'errorHandler', label: 'ERROR HANDLER', title: 'If it fails', icon: ShieldAlert, tile: '#ffd7d9', ink: '#a2191f', group: 'Flow', flows: ['api', 'trigger', 'decision', 'integration'], sub: d => `${(d?.fields || []).length} fallback values` },
  { kind: 'switch',    label: 'SWITCH',     title: 'Switch by value', icon: Split,       tile: '#ffd8bd', ink: '#8a3800', group: 'Flow', flows: ['api', 'trigger', 'decision', 'integration'], sub: d => d?.value ? String(d.value).replace(/^input\.body\./, '') : undefined },
  { kind: 'wait',      label: 'WAIT',       title: 'Wait',          icon: Timer,       tile: '#e0e0e0', ink: '#161616', group: 'Flow', flows: ['api', 'trigger', 'decision', 'integration'], sub: d => `${d?.ms ?? 0} ms` },
  { kind: 'stop',      label: 'STOP',       title: 'Stop and answer', icon: Octagon,  tile: 'transparent', ink: '#3B4752', end: true, group: 'Flow', flows: ['api', 'trigger', 'decision', 'integration'], sub: d => d?.status ? `status ${d.status}` : 'return to caller' },
  { kind: 'decisiontable', label: 'DECISION TABLE', title: 'Decision table', icon: Table, tile: '#d0e2ff', ink: '#0043ce', group: 'Decide', flows: ['api', 'trigger', 'decision', 'integration'], sub: d => `${(d?.rows || []).length} rows · ${d?.hit === 'all' ? 'every match' : 'first match'}` },
  { kind: 'filterlist', label: 'FILTER LIST', title: 'Filter list',  icon: ListFilter,  tile: '#e8daff', ink: '#6929c4', group: 'Data', flows: ['api', 'trigger', 'decision', 'integration'], sub: d => d?.where },
  { kind: 'sortlist',  label: 'SORT LIST',  title: 'Sort list',     icon: ArrowDownUp, tile: '#e8daff', ink: '#6929c4', group: 'Data', flows: ['api', 'trigger', 'decision', 'integration'], sub: d => d?.by ? `${d.by} ${d.order === 'desc' ? 'high first' : 'low first'}` : undefined },
  { kind: 'cache',     label: 'CACHE',      title: 'Cache',         icon: HardDrive,   tile: '#a7f0ba', ink: '#0e6027', group: 'Data', flows: ['api', 'trigger', 'decision', 'integration'], sub: d => d?.mode === 'set' ? 'keep' : 'read' },
  { kind: 'notifyStep', label: 'NOTIFY',    title: 'Notify / webhook', icon: BellRing, tile: '#ffd7d9', ink: '#a2191f', group: 'People', flows: ['api', 'trigger', 'decision', 'integration'], sub: d => d?.url ? String(d.url).replace(/^https?:\/\//, '').slice(0, 28) : undefined },
  { kind: 'humantask', label: 'HUMAN TASK', title: 'Person reviews', icon: UserCheck, tile: '#ffd8bd', ink: '#8a3800', group: 'People', flows: ['api', 'trigger', 'decision', 'integration'], sub: d => [d?.team, d?.slaHours ? `${d.slaHours} h` : undefined].filter(Boolean).join(' · ') || undefined },
  { kind: 'merge',     label: 'MERGE',      title: 'Merge',         icon: Merge,       tile: '#e8daff', ink: '#6929c4', group: 'Logic', flows: ['decision', 'integration'] },
  { kind: 'branch',    label: 'BRANCH',     title: 'Branch',        icon: GitBranch,   tile: '#ffd8bd', ink: '#8a3800', group: 'Logic', flows: ['decision', 'integration', 'api', 'trigger'], sub: d => short(d?.condition) },
  { kind: 'transform', label: 'TRANSFORM',  title: 'Transform',     icon: Wand2,       tile: '#e8daff', ink: '#6929c4', group: 'Logic', flows: ['decision', 'integration', 'api', 'trigger'], sub: d => d?.target },
  // ---- Strategy (work on one list of items)
  { kind: 'items', label: 'ITEMS',  title: 'Items',  icon: List,                tile: '#d0e2ff', ink: '#0043ce', group: 'Strategy', flows: ['decision'], sub: d => d?.dataset ? `Data set ${d.dataset}` : d?.from ? `From ${String(d.from).replace(/^input\./, '')}` : undefined },
  { kind: 'screen', label: 'FILTER', title: 'Filter', icon: ListFilter,         tile: '#ffd8bd', ink: '#8a3800', group: 'Strategy', flows: ['decision'], sub: d => short(d?.condition) },
  { kind: 'score', label: 'SCORE',  title: 'Score',  icon: Gauge,               tile: '#e8daff', ink: '#6929c4', group: 'Strategy', flows: ['decision'], sub: d => d?.ruleSlug ? String(d.ruleSlug).split('/').pop() : short(d?.expression) },
  { kind: 'rank',  label: 'RANK',   title: 'Rank',   icon: ArrowDownWideNarrow, tile: '#e8daff', ink: '#6929c4', group: 'Strategy', flows: ['decision'], sub: d => (d?.weights || []).filter((w: any) => w.term).map((w: any) => `${w.weight}×${w.term}`).join(' + ') || undefined },
  { kind: 'pick',  label: 'PICK',   title: 'Pick',   icon: Coins,               tile: '#a7f0ba', ink: '#0e6027', group: 'Strategy', flows: ['decision'], sub: d => d?.mode === 'budget' ? `Within budget ${d.budget ?? ''}` : `Top ${d?.n || 1}` },
  { kind: 'findings',  label: 'OUTPUT',     title: 'Findings',      icon: CheckCheck,  tile: '#e0e0e0', ink: '#161616', locked: true, end: true, group: 'End', flows: ['decision', 'integration'], sub: () => 'ERROR · WARNING' },
  { kind: 'output',    label: 'OUTPUT',     title: 'Output',        icon: LogOut,      tile: '#e0e0e0', ink: '#161616', locked: true, end: true, group: 'End', flows: ['decision', 'integration'] },
];

export const STEP_BY_KIND: Record<string, StepMeta> = Object.fromEntries(STEPS.map(s => [s.kind, s]));
STEP_BY_KIND.rulecall = STEP_BY_KIND.ruleCall;
STEP_BY_KIND.fanout = STEP_BY_KIND.parallel;
STEP_BY_KIND.assign = STEP_BY_KIND.transform;
STEP_BY_KIND.apiinput = STEP_BY_KIND.apiInput;
STEP_BY_KIND.apiresponse = STEP_BY_KIND.apiResponse;
STEP_BY_KIND.topiccall = STEP_BY_KIND.topicCall;
STEP_BY_KIND.errorhandler = STEP_BY_KIND.errorHandler;
STEP_BY_KIND.notifystep = STEP_BY_KIND.notifyStep;
STEP_BY_KIND.calldecisionflow = STEP_BY_KIND.callDecisionFlow;

export function metaFor(kind?: string): StepMeta {
  return STEP_BY_KIND[kind || ''] || { kind: kind || 'step', label: String(kind || 'STEP').toUpperCase(), title: kind || 'Step', icon: FileCode2, tile: '#e0e0e0', ink: '#161616', group: 'Other', flows: [] };
}
