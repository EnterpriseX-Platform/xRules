// Strategy optimisation: a policy or risk user picks numbers in a product's rules (cut-offs in decision tables, multipliers
// and caps in calculations, live settings), gives each a range and a step, and states targets (approval at least, bad rate
// at most, no line above a limit the answer holds, a total limit at most) and what to maximise. The optimiser runs the product over a dataset of past applications that carries a bad
// flag, with each candidate setting, and keeps every point it tried: an efficient frontier (approval vs bad rate), the best
// candidates, and for one of them the values against Live and what changes. "Create draft" writes the values into the
// rules' working copies (and live settings as a change request) — the normal tests and approval follow; nothing goes live.
//
// Evaluation goes through an Evaluator. The default compiles the topic once per candidate (compileTopic, the engine's
// batch path) and decides the rows in process. The large-scale simulation service can be put in its place
// (setEvaluator) without touching the search.
import type { ServedPlan } from './served.js';
import type { Limit } from './limits-run.js';
import { prisma } from '../config/database.js';
import { NotFoundError, ValidationError } from '../utils/errors.js';
import { assertProjectAccess } from '../services/_access.js';
import { assertViewItem, assertViewRows, mayViewIds, onlySeen } from '../services/view.js';
import { assertRuleChange } from '../services/edit-any.js';
import { rehearse } from './reach-out.js';
import type { AuthUser } from '../middleware/auth.js';

// ------------------------------------------------------------------------------------------------ types
/** A number that may vary: one number inside a rule's text (decision table cell or calculation), or a live setting. */
export interface Param {
  id: string; label: string; kind: 'cell' | 'setting';
  ruleId?: string; path?: string; from?: number; to?: number; original?: string;   // cell
  settingId?: string; settingName?: string; product?: string;                        // setting
  current: number; min: number; max: number; step: number;
}
/** lineCap: a field of the answer no approved line may be above (the most the income allows); maxTotalLimit: all approved lines together. */
export interface Targets { minApproval?: number | null; maxBadRate?: number | null; maxTotalLimit?: number | null; lineCap?: string | null; objective: 'approval' | 'limit' | 'profit' | 'badrate' }
export interface Economics { margin: number; loss: number }
export interface OptimiseConfig {
  topicId: string; dataset: string; badField: string; limitField?: string | null; approve: string[];
  params: Param[]; targets: Targets; economics?: Economics; budget?: number; sample?: number;
}
/** plan: what is live (approved versions with their variables, and flows); definitions are put on top of it */
export interface Candidate { definitions: Record<string, any>; settings: Record<string, Record<string, any>>; plan?: ServedPlan; /** the same for every candidate of a search */ limits?: Limit[] }
export interface RowOutcome { outcome: any; output: any; error?: string }
export interface Evaluator { name: string; evaluate(topicId: string, c: Candidate, rows: any[]): Promise<RowOutcome[]> }
/** overLimit: approved lines above the line cap; only where a cap was asked for. */
export interface Metrics { n: number; approved: number; approvalRate: number; bads: number; badRate: number; totalLimit: number; profit: number; errors: number; overLimit?: number }
export interface Point { values: number[]; metrics: Metrics; feasible: boolean; score: number; how: string }

// ------------------------------------------------------------------------------------------------ evaluator
/** In-process: the compiled topic (same as a batch thread) decides every row; settings come from the run's overrides. */
export const inlineEvaluator: Evaluator = {
  name: 'compiled product (in process)',
  async evaluate(topicId, c, rows) {
    const { compileTopic } = await import('./topic-run.js');
    const { settingOverrides } = await import('./product-settings.js');
    return settingOverrides.run(c.settings, async () => {
      const t = await compileTopic(topicId, { overrides: c.definitions, plan: c.plan, limits: c.limits });
      const out: RowOutcome[] = new Array(rows.length);
      for (let i = 0; i < rows.length; i++) {
        try { const r = await t.decide(rows[i]); out[i] = { outcome: r.output?.outcome, output: r.output }; }
        catch (e: any) { out[i] = { outcome: null, output: null, error: String(e?.message || e) }; }
      }
      return out;
    });
  },
};
let evaluator: Evaluator = inlineEvaluator;
/** Swap in another way of running a candidate over the rows (the large-scale simulation service). */
export function setEvaluator(e: Evaluator) { evaluator = e; }

// ------------------------------------------------------------------------------------------------ numbers in rules
const NUM = /(?<![\w.])-?\d+(?:\.\d+)?(?![\w.])/g;
const getPath = (o: any, p: string) => p.split('.').reduce((a, k) => a?.[k], o);
/** A field by its name, else by its path: a column of a file may have dots in its name. */
const fieldAt = (o: any, p: string) => (o && typeof o === 'object' && p in o ? o[p] : getPath(o, p));
const setPath = (o: any, p: string, v: any) => { const ks = p.split('.'); const last = ks.pop()!; const t = ks.reduce((a, k) => a[k], o); t[last] = v; };
const strip = (s: string) => s.replace(/"[^"]*"/g, m => ' '.repeat(m.length));   // numbers inside quoted text are words

/** Every text in a definition that can hold a number: calculation lines, decision table conditions and results. */
function texts(def: any): { path: string; text: string; where: string }[] {
  const out: { path: string; text: string; where: string }[] = [];
  (def?.lines || []).forEach((l: any, i: number) => { if (typeof l?.expr === 'string') out.push({ path: `lines.${i}.expr`, text: l.expr, where: l.name || `line ${i + 1}` }); });
  const cols: any[] = def?.inputs || []; const outs: any[] = def?.outputs || [];
  (def?.rules || []).forEach((r: any, i: number) => {
    (r?.inputs || []).forEach((c: any, k: number) => { if (typeof c === 'string') out.push({ path: `rules.${i}.inputs.${k}`, text: c, where: `row ${i + 1} · ${cols[k]?.label || cols[k]?.name || `column ${k + 1}`}` }); });
    (r?.outputs || []).forEach((c: any, k: number) => { if (typeof c === 'string' || typeof c === 'number') out.push({ path: `rules.${i}.outputs.${k}`, text: String(c), where: `row ${i + 1} · ${outs[k]?.label || outs[k]?.name || `result ${k + 1}`}` }); });
  });
  return out;
}

/** The numbers a user can choose from in a topic: per rule, each number with the text around it; and the live settings. */
export async function numbers(topicId: string, user: AuthUser) {
  const t = await prisma.topic.findFirst({ where: { id: topicId, deletedAt: null } }); if (!t) throw new NotFoundError('Product');
  await assertProjectAccess(t.projectId, user); await assertViewItem('topic', t.id, user);
  const base = await baseDefinitions(t);
  const rules = await prisma.rule.findMany({ where: { topicId: t.id }, select: { id: true, projectId: true, name: true, type: true, definition: true }, orderBy: { name: 'asc' } });
  const out = (await onlySeen('rule', rules, user)).map(r => {               // a scorecard of the product follows Models
    const def = base.overrides[r.id] ?? r.definition;
    const items: any[] = [];
    for (const x of texts(def)) {
      const s = strip(x.text); let m: RegExpExecArray | null; NUM.lastIndex = 0;
      while ((m = NUM.exec(s))) items.push({ path: x.path, from: m.index, to: m.index + m[0].length, value: Number(m[0]), where: x.where, text: x.text });
    }
    return { ruleId: r.id, rule: r.name, type: r.type, numbers: items };
  }).filter(r => r.numbers.length);
  const settings = await prisma.productSetting.findMany({ where: { projectId: t.projectId, deletedAt: null } });
  const product = t.product;
  return {
    topic: { id: t.id, name: t.name, product }, live: base.release,
    rules: out,
    settings: settings.filter(s => (s as any).tunable).flatMap(s => Object.entries((s.values as any) || {}).filter(([p, v]) => (!product || p === product) && !isNaN(Number(v))).map(([p, v]) => ({ settingId: s.id, name: s.name, product: p, value: Number(v) }))),
  };
}

type Base = { overrides: Record<string, any>; release: string | null; plan?: ServedPlan; limits: Limit[] };
/** What runs as Live: the release serving the product, else the latest approved versions; the working copies while nothing is approved. */
async function baseDefinitions(t: any): Promise<Base> {
  const { planOrNull, planOverrides } = await import('./served.js');
  const [plan, limits] = await Promise.all([planOrNull(t), import('./limits.js').then(m => m.limitsFor(t.projectId, t.id))]);
  return { overrides: planOverrides(plan), release: plan?.release?.name || null, plan: plan || undefined, limits };
}

/** A rule named by a number to vary: one of the product's own project. */
async function ruleOf(id: string, projectId: string) {
  const r = await prisma.rule.findFirst({ where: { id: String(id), projectId }, select: { id: true, projectId: true, name: true, definition: true, locked: true, lockedById: true, reviewState: true } });
  if (!r) throw new NotFoundError('Rule');
  return r;
}

/** A candidate: Live with the chosen numbers put in. */
async function buildCandidate(t: any, params: Param[], values: number[], base: Base): Promise<Candidate> {
  // with a plan only the changed rules are given: the others keep the variables they were approved with
  const definitions: Record<string, any> = base.plan ? {} : { ...base.overrides };
  const settings: Record<string, Record<string, any>> = {};
  const byRule = new Map<string, { p: Param; v: number }[]>();
  params.forEach((p, i) => {
    if (p.kind === 'setting') (settings[String(p.settingName).toLowerCase()] ||= {})[p.product!] = values[i];
    else { const a = byRule.get(p.ruleId!) || []; a.push({ p, v: values[i] }); byRule.set(p.ruleId!, a); }
  });
  for (const [ruleId, list] of byRule) {
    const src = base.overrides[ruleId] ?? (await ruleOf(ruleId, t.projectId)).definition;
    definitions[ruleId] = patch(src, list);
  }
  return { definitions, settings, plan: base.plan, limits: base.limits };
}
const liveCandidate = (base: Base): Candidate => ({ definitions: base.plan ? {} : base.overrides, settings: {}, plan: base.plan, limits: base.limits });

/** Put values into a definition: per text, right to left so earlier positions stay where they are. */
export function patch(def: any, list: { p: Param; v: number }[]) {
  const d = JSON.parse(JSON.stringify(def ?? {}));
  const byPath = new Map<string, { p: Param; v: number }[]>();
  for (const x of list) { const a = byPath.get(x.p.path!) || []; a.push(x); byPath.set(x.p.path!, a); }
  for (const [path, xs] of byPath) {
    const raw = getPath(d, path); let s = String(raw ?? '');
    for (const { p, v } of [...xs].sort((a, b) => b.p.from! - a.p.from!)) {
      const was = s.slice(p.from!, p.to!);
      if (p.original !== undefined && was !== p.original) throw new ValidationError(`${p.label}: the rule changed (found "${was}" where ${p.original} was)`);
      s = s.slice(0, p.from!) + fmtNum(v) + s.slice(p.to!);
    }
    setPath(d, path, typeof raw === 'number' ? Number(s) : s);
  }
  return d;
}
const fmtNum = (v: number) => String(Math.round(v * 1e6) / 1e6);

// ------------------------------------------------------------------------------------------------ measuring
const truthy = (v: any) => v === true || v === 1 || (typeof v === 'string' && /^(1|y|yes|true|bad)$/i.test(v.trim()));
const num = (v: any) => { const n = Number(typeof v === 'string' ? v.replace(/,/g, '') : v); return isFinite(n) ? n : 0; };

export function measure(res: RowOutcome[], rows: any[], c: Pick<OptimiseConfig, 'badField' | 'limitField' | 'approve' | 'economics'> & { targets?: Pick<Targets, 'lineCap'> }): Metrics {
  const ok = new Set((c.approve?.length ? c.approve : ['Approve']).map(s => String(s).toLowerCase()));
  const e = c.economics || { margin: 0.06, loss: 0.75 };
  const cap = (c.limitField && c.targets?.lineCap) || null;                    // an answer without the cap allows no line
  let approved = 0, bads = 0, limit = 0, profit = 0, errors = 0, over = 0;
  res.forEach((r, i) => {
    if (r.error) { errors++; return; }
    if (!ok.has(String(r.outcome ?? '').toLowerCase())) return;
    approved++;
    const l = c.limitField ? num(fieldAt(r.output, c.limitField)) : 0;
    if (cap && l > num(fieldAt(r.output, cap)) + 1e-6) over++;
    const bad = truthy(fieldAt(rows[i], c.badField));
    if (bad) { bads++; profit -= l * e.loss; } else profit += l * e.margin;
    limit += l;
  });
  const n = res.length;
  return { n, approved, approvalRate: n ? approved / n : 0, bads, badRate: approved ? bads / approved : 0, totalLimit: Math.round(limit), profit: Math.round(profit), errors, ...(cap ? { overLimit: over } : {}) };
}

function judge(m: Metrics, t: Targets) {
  // each miss as a share, so a search that starts outside the targets knows which way is nearer
  const short = Math.max(0, (t.minApproval ?? 0) - m.approvalRate) + Math.max(0, m.badRate - (t.maxBadRate ?? 1))
    + (m.overLimit || 0) / Math.max(1, m.approved) + (t.maxTotalLimit == null ? 0 : Math.max(0, m.totalLimit - t.maxTotalLimit) / Math.max(1, t.maxTotalLimit));
  const goal = t.objective === 'limit' ? m.totalLimit : t.objective === 'profit' ? m.profit : t.objective === 'badrate' ? -m.badRate : m.approvalRate;
  return { feasible: short <= 1e-12 && m.errors === 0, goal, short };
}
/** Higher is better: every feasible point beats every infeasible one; infeasible ones by how far off the targets they are. */
const scoreOf = (m: Metrics, t: Targets) => { const j = judge(m, t); return j.feasible ? j.goal : -1e15 * (1 + j.short); };

// ------------------------------------------------------------------------------------------------ searching
export function grid(p: Param): number[] {
  const step = Math.abs(p.step) || 1; const out: number[] = [];
  for (let v = p.min; v <= p.max + step * 1e-9 && out.length < 400; v += step) out.push(Math.round(v * 1e6) / 1e6);
  return out.length ? out : [p.current];
}
const nearest = (vals: number[], v: number) => vals.reduce((b, x, i) => Math.abs(x - v) < Math.abs(vals[b] - v) ? i : b, 0);

/** Pareto frontier over (approval up, bad rate down): the points no other point beats on both. */
export function frontier(points: Point[]): number[] {
  // one point per (approval, bad rate): ties (numbers that do not move either) are the same place on the chart
  const at = new Set<string>();
  const idx = points.map((_, i) => i).filter(i => { if (points[i].metrics.errors) return false; const k = `${points[i].metrics.approvalRate}|${points[i].metrics.badRate}`; if (at.has(k)) return false; at.add(k); return true; });
  const keep = idx.filter(i => !idx.some(j => j !== i && points[j].metrics.approvalRate >= points[i].metrics.approvalRate && points[j].metrics.badRate <= points[i].metrics.badRate
    && (points[j].metrics.approvalRate > points[i].metrics.approvalRate || points[j].metrics.badRate < points[i].metrics.badRate)));
  return keep.sort((a, b) => points[a].metrics.approvalRate - points[b].metrics.approvalRate);
}

/** Grid when every combination fits the budget; else coordinate search from the current values, then an evolutionary pass. */
export async function search(params: Param[], targets: Targets, budget: number, evalAt: (values: number[]) => Promise<Metrics>, onProgress?: (done: number, total: number) => Promise<void>, rand = Math.random) {
  const axes = params.map(grid);
  const seen = new Map<string, Point>();
  const order: Point[] = [];
  const at = async (ix: number[], how: string) => {
    const values = ix.map((k, i) => axes[i][k]); const key = values.join('|');
    const hit = seen.get(key); if (hit) return hit;
    if (seen.size >= budget) return null;
    const metrics = await evalAt(values);
    const pt: Point = { values, metrics, feasible: judge(metrics, targets).feasible, score: scoreOf(metrics, targets), how };
    seen.set(key, pt); order.push(pt);
    if (onProgress && order.length % 5 === 0) await onProgress(order.length, budget);
    return pt;
  };
  const combos = axes.reduce((n, a) => n * a.length, 1);
  let method: string;
  if (combos <= budget) {
    method = 'grid';
    const ix = axes.map(() => 0);
    for (let n = 0; n < combos; n++) {
      await at(ix, 'grid');
      for (let i = ix.length - 1; i >= 0; i--) { if (++ix[i] < axes[i].length) break; ix[i] = 0; }
    }
  } else {
    method = 'coordinate + evolutionary';
    let best = params.map((p, i) => nearest(axes[i], p.current));
    let bestPt = await at(best, 'start');
    // coordinate search: one parameter at a time across its whole range (spread evenly when long), keep the best
    const perAxis = Math.max(5, Math.floor(budget * 0.4 / Math.max(1, params.length * 2)));
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < params.length; i++) {
        const n = axes[i].length; const ks = n <= perAxis ? axes[i].map((_, k) => k) : Array.from({ length: perAxis }, (_, k) => Math.round(k * (n - 1) / (perAxis - 1)));
        for (const k of ks) { const ix = [...best]; ix[i] = k; const pt = await at(ix, 'coordinate'); if (pt && bestPt && pt.score > bestPt.score) { best = ix; bestPt = pt; } }
      }
    }
    // evolutionary: keep the best dozen, children cross two parents and move a parameter a few steps
    const keyOf = (pt: Point) => pt.values.map((v, i) => nearest(axes[i], v));
    let stale = 0;
    while (seen.size < budget && stale < 200) {
      const pool = [...seen.values()].sort((a, b) => b.score - a.score).slice(0, 12);
      const pick = () => keyOf(pool[Math.floor(rand() * rand() * pool.length)]);
      const a = pick(), b = pick();
      const child = a.map((k, i) => (rand() < 0.5 ? k : b[i]));
      const i = Math.floor(rand() * child.length); const span = Math.max(1, Math.round(axes[i].length / 6));
      child[i] = Math.max(0, Math.min(axes[i].length - 1, child[i] + Math.round((rand() * 2 - 1) * span) || (rand() < 0.5 ? 1 : -1)));
      const before = seen.size; await at(child, 'evolutionary'); stale = seen.size === before ? stale + 1 : 0;
    }
  }
  return { method, combos, points: order };
}

// ------------------------------------------------------------------------------------------------ rows
const dataSetOf = async (projectId: string, dataset: string) => { const ds = await prisma.dataset.findFirst({ where: { projectId, OR: [{ id: dataset }, { slug: dataset }] } }); if (!ds) throw new NotFoundError('Dataset'); return ds; };
/** The most rows a search reads, and how many of a made-up data set when nobody says: its rows are all drawn from the same few, more of them only take longer. */
const MOST_ROWS = 200_000, MADE_UP_ROWS = 20_000;
export async function loadRows(projectId: string, dataset: string, sample?: number): Promise<any[]> {
  const ds = await dataSetOf(projectId, dataset); const n = Math.max(0, Math.floor(Number(sample || 0)));
  let rows: any[] = [];
  if ((ds as any).activeSnapshotId) rows = (await prisma.datasetRow.findMany({ where: { snapshotId: (ds as any).activeSnapshotId }, orderBy: { idx: 'asc' }, take: n ? Math.min(n, MOST_ROWS) : MOST_ROWS, select: { data: true } })).map(r => r.data);
  // a made-up large data set stores no rows: they are made when they are read
  if (!rows.length && ds.activeSnapshotId && ds.rowCount) rows = (await (await import('./simulation.js')).readRows(ds.activeSnapshotId, 0, Math.min(ds.rowCount, n ? Math.min(n, MOST_ROWS) : MADE_UP_ROWS))).map(r => r.data);
  if (!rows.length && Array.isArray(ds.inline)) rows = ds.inline as any[];
  rows = rows.map(r => (r && typeof r === 'object' && r.input && typeof r.input === 'object' ? { ...r.input, ...Object.fromEntries(Object.entries(r).filter(([k]) => k !== 'input')) } : r));
  if (!rows.length) throw new ValidationError(`${ds.name} has no rows`);
  return n && n < rows.length ? rows.slice(0, n) : rows;
}

// ------------------------------------------------------------------------------------------------ the run
function checkConfig(c: OptimiseConfig) {
  if (!c.topicId) throw new ValidationError('Choose a product');
  if (!c.dataset) throw new ValidationError('Choose a dataset with past applications');
  if (!c.badField) throw new ValidationError('Say which column holds the bad flag');
  if (!Array.isArray(c.params) || !c.params.length) throw new ValidationError('Choose at least one number to vary');
  if (c.params.length > 8) throw new ValidationError('Vary at most 8 numbers at a time');
  for (const p of c.params) {
    if (![p.min, p.max, p.step, p.current].every(v => typeof v === 'number' && isFinite(v))) throw new ValidationError(`${p.label}: give a lowest, highest and step`);
    if (p.min > p.max) throw new ValidationError(`${p.label}: lowest is above highest`);
    if (!(p.step > 0)) throw new ValidationError(`${p.label}: the step must be above 0`);
  }
  const most = c.targets?.maxTotalLimit;
  if (most != null && !(typeof most === 'number' && isFinite(most) && most >= 0)) throw new ValidationError('The total limit at most must be a number');
  if ((most != null || c.targets?.lineCap) && !c.limitField) throw new ValidationError('Say which field of the answer holds the limit');
}

export async function start(projectId: string, name: string, config: OptimiseConfig, user: AuthUser) {
  const p = await assertProjectAccess(projectId, user, 'write');   // a search is a heavy run that changes nothing: the project role is enough, and View on what it reads
  checkConfig(config);
  const t = await prisma.topic.findFirst({ where: { id: config.topicId, projectId: p.id, deletedAt: null } }); if (!t) throw new NotFoundError('Product');
  await assertViewItem('topic', t.id, user);
  for (const id of new Set(config.params.filter(x => x.kind !== 'setting').map(x => x.ruleId!))) { await ruleOf(id, p.id); await assertViewItem('rule', id, user); }
  await assertViewItem('dataset', (await dataSetOf(p.id, config.dataset)).id, user);
  const sim = await prisma.simulation.create({ data: { name: name || `Optimise ${t.name}`, kind: 'OPTIMISE' as any, config: config as any, status: 'RUNNING', startedAt: new Date(), projectId: p.id } });
  const left = new Set<string>();                                              // a search decides every row many times: no step writes or sends
  rehearse(left, () => run(sim.id, t, config, left)).catch(async e => { await prisma.simulation.update({ where: { id: sim.id }, data: { status: 'FAILED', finishedAt: new Date(), result: { error: String(e?.message || e) } } }).catch(() => {}); });
  return fmt(sim);
}

async function run(simId: string, t: any, config: OptimiseConfig, left: Set<string>) {
  const t0 = Date.now();
  const rows = await loadRows(t.projectId, config.dataset, config.sample);
  const base = await baseDefinitions(t);
  const evalAt = async (values: number[]) => measure(await evaluator.evaluate(t.id, await buildCandidate(t, config.params, values, base), rows), rows, config);
  const live = measure(await evaluator.evaluate(t.id, liveCandidate(base), rows), rows, config);
  const budget = Math.max(10, Math.min(Number(config.budget || 150), 1000));
  const progress = async (done: number, total: number) => { await prisma.simulation.update({ where: { id: simId }, data: { result: { progress: { done, total } } as any } }); };
  const s = await search(config.params, config.targets, budget, evalAt, progress);
  const front = frontier(s.points);
  const ranked = s.points.map((pt, i) => ({ i, pt })).sort((a, b) => b.pt.score - a.pt.score);
  const top = Array.from(new Set([...ranked.slice(0, 15).map(x => x.i), ...front])).sort((a, b) => s.points[b].score - s.points[a].score);
  const result = {
    method: s.method, combinations: s.combos, evaluated: s.points.length, rows: rows.length, seconds: Math.round((Date.now() - t0) / 100) / 10,
    evaluator: evaluator.name, live: { release: base.release, metrics: live },
    current: config.params.map(p => p.current),
    points: s.points.map(pt => ({ v: pt.values, m: pt.metrics, f: pt.feasible, h: pt.how })),
    frontier: front, candidates: top.slice(0, 25), best: ranked.find(x => x.pt.feasible)?.i ?? null, notPerformed: [...left],
  };
  await prisma.simulation.update({ where: { id: simId }, data: { status: 'SUCCESS', finishedAt: new Date(), result: result as any } });
}

const fmt = (s: any) => ({ id: s.id, name: s.name, config: s.config, status: String(s.status).toLowerCase(), result: s.result, startedAt: s.startedAt?.toISOString?.() ?? s.startedAt, finishedAt: s.finishedAt?.toISOString?.() ?? s.finishedAt, createdAt: s.createdAt?.toISOString?.() ?? s.createdAt, projectId: s.projectId });

export async function list(projectId: string, user: AuthUser) {
  const p = await assertProjectAccess(projectId, user);
  const rows = await prisma.simulation.findMany({ where: { projectId: p.id, kind: 'OPTIMISE' as any }, orderBy: { createdAt: 'desc' }, take: 30, select: { id: true, name: true, status: true, createdAt: true, startedAt: true, finishedAt: true, projectId: true, config: true } });
  const of = (r: any) => String(r.config?.topicId || ''); const may = await mayViewIds('topic', rows.map(of), user);
  return rows.filter(r => may(of(r))).map(r => fmt({ ...r, result: undefined }));
}
async function load(id: string, user: AuthUser, level?: 'write') {
  const s = await prisma.simulation.findUnique({ where: { id } });
  if (!s || (s.kind as any) !== 'OPTIMISE') throw new NotFoundError('Optimisation');
  await assertProjectAccess(s.projectId, user, level); await assertViewItem('topic', String((s.config as any)?.topicId || ''), user);
  return s;
}
export async function get(id: string, user: AuthUser) { return fmt(await load(id, user)); }

/** One candidate run again directly against Live: the values, the metrics both ways and which applications move. */
export async function compare(id: string, index: number, user: AuthUser) {
  const s = await load(id, user); const c = s.config as any as OptimiseConfig; const r: any = s.result;
  const pt = r?.points?.[index]; if (!pt) throw new NotFoundError('Candidate');
  const t = await prisma.topic.findFirst({ where: { id: c.topicId, projectId: s.projectId } }); if (!t) throw new NotFoundError('Product');
  await assertViewRows({ projectId: t.projectId, source: { kind: 'dataset', dataset: (await dataSetOf(t.projectId, c.dataset)).slug } }, user);
  const rows = await loadRows(t.projectId, c.dataset, c.sample);
  const base = await baseDefinitions(t);
  const left = new Set<string>();
  const [a, b] = await rehearse(left, async () => [await evaluator.evaluate(t.id, liveCandidate(base), rows), await evaluator.evaluate(t.id, await buildCandidate(t, c.params, pt.v, base), rows)]);
  const ok = new Set((c.approve?.length ? c.approve : ['Approve']).map(x => String(x).toLowerCase()));
  const app = (x: RowOutcome) => !x.error && ok.has(String(x.outcome ?? '').toLowerCase());
  let nowApproved = 0, nowDeclined = 0, badsIn = 0, badsOut = 0, limitUp = 0, limitDown = 0;
  a.forEach((x, i) => {
    const y = b[i]; const bad = truthy(fieldAt(rows[i], c.badField));
    if (!app(x) && app(y)) { nowApproved++; if (bad) badsIn++; }
    if (app(x) && !app(y)) { nowDeclined++; if (bad) badsOut++; }
    if (app(x) && app(y) && c.limitField) { const d = num(fieldAt(y.output, c.limitField)) - num(fieldAt(x.output, c.limitField)); if (d > 0) limitUp++; if (d < 0) limitDown++; }
  });
  const outcomes = (res: RowOutcome[]) => res.reduce((o: Record<string, number>, x) => { const k = x.error ? 'Error' : String(x.outcome ?? '(none)'); o[k] = (o[k] || 0) + 1; return o; }, {});
  return {
    values: c.params.map((p, i) => ({ label: p.label, live: p.current, candidate: pt.v[i] })),
    live: measure(a, rows, c), candidate: measure(b, rows, c), stored: pt.m,
    moves: { nowApproved, nowDeclined, badsIn, badsOut, limitUp, limitDown },
    outcomes: { live: outcomes(a), candidate: outcomes(b) }, notPerformed: [...left],
  };
}

/** Write a candidate's values into the working copies of the rules (and propose live settings for approval). Never publishes. */
export async function createDraft(id: string, index: number, user: AuthUser) {
  const s = await load(id, user, 'write'); const c = s.config as any as OptimiseConfig; const r: any = s.result;
  const pt = r?.points?.[index]; if (!pt) throw new NotFoundError('Candidate');
  const byRule = new Map<string, { p: Param; v: number }[]>();
  const settingChanges: { settingId: string; product: string; to: number }[] = [];
  c.params.forEach((p, i) => {
    if (p.kind === 'setting') { if (pt.v[i] !== p.current) settingChanges.push({ settingId: p.settingId!, product: p.product!, to: pt.v[i] }); return; }
    const a = byRule.get(p.ruleId!) || []; a.push({ p, v: pt.v[i] }); byRule.set(p.ruleId!, a);
  });
  const { updateRule } = await import('../services/rules.service.js');
  const rules: any[] = [];
  // check every rule first, so a draft is either written whole or not at all
  const planned: { ruleId: string; name: string; def: any; changes: any[] }[] = [];
  for (const [ruleId, list] of byRule) {
    const rule = await ruleOf(ruleId, s.projectId);
    await assertRuleChange(rule, user);
    const def = patch(rule.definition, list);
    planned.push({ ruleId, name: rule.name, def, changes: list.map(x => ({ label: x.p.label, from: x.p.current, to: x.v })) });
  }
  // the request for live settings first: it has its own right (tuning), and refused it leaves the rules as they are
  let request: any = null;
  if (settingChanges.length) request = await (await import('./ops.js')).requestChange({ projectId: s.projectId, changes: settingChanges, note: `From optimisation ${s.name}` }, user);
  for (const x of planned) { await updateRule(x.ruleId, { definition: x.def } as any, user); rules.push({ ruleId: x.ruleId, rule: x.name, changes: x.changes }); }
  const draft = { at: new Date().toISOString(), by: user.email || user.userId, candidate: index, rules, settingsRequest: request?.id || null };
  await prisma.simulation.update({ where: { id: s.id }, data: { result: { ...r, draft } } });
  return draft;
}

/** A candidate as a version to simulate at scale (large-scale simulation, platform/simulation.ts): its rule
 *  definitions and live settings, and a name people recognise. */
export async function candidateOverrides(id: string, index: number, user: AuthUser): Promise<Candidate & { label: string }> {
  const s = await load(id, user); const c = s.config as any as OptimiseConfig; const r: any = s.result;
  const pt = r?.points?.[index]; if (!pt) throw new NotFoundError('Candidate');
  const t = await prisma.topic.findFirst({ where: { id: c.topicId, projectId: s.projectId } }); if (!t) throw new NotFoundError('Product');
  const base = await baseDefinitions(t);
  const cand = await buildCandidate(t, c.params, pt.v, base);
  return { ...cand, label: `${s.name} · candidate ${index + 1}` };
}
