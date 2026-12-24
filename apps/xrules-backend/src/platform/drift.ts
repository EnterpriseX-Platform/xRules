// Pure helpers for decision monitoring: reading a decision record, binning values, PSI/CSI.
// No database here so the arithmetic is tested on its own (see __tests__/drift.test.ts).
import { ValidationError } from '../utils/errors.js';

export type Bins = Record<string, number>;
/** How a field is cut into bins: numbers by fixed edges (taken once, so PSI compares like with like), text by value. */
export type Cut = { kind: 'num'; edges: number[] } | { kind: 'cat'; values: string[] };

export const MISSING = 'missing';
export const OTHER = 'other';

/** Flatten a nested object to dotted paths ({Application: {Age: 3}} → {'Application.Age': 3}). Arrays are left out. */
export function flatten(o: any, prefix = '', out: Record<string, any> = {}): Record<string, any> {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return out;
  for (const [k, v] of Object.entries(o)) {
    if (k.startsWith('_')) continue;
    const p = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) flatten(v, p, out);
    else if (!Array.isArray(v)) out[p] = v;
  }
  return out;
}

/** What the caller sent: an API call is stored as { params, query, body }, a topic run as the data itself. */
export const inputOf = (input: any) => (input && typeof input === 'object' && input.body && typeof input.body === 'object' && ('query' in input || 'params' in input) ? input.body : input);

/** The decision answer whatever wrapped it: an API response envelope, a gateway envelope with outputs, or a topic run. */
export function answer(output: any): { outcome: string | null; reasons: string[]; get: (f: string) => any } {
  const b = output?.__apiResponse ? output.body : output;
  const o = b && typeof b === 'object' ? b : {};
  const outs = o.outputs && typeof o.outputs === 'object' ? o.outputs : {};
  const raw = Array.isArray(o.reasons) ? o.reasons : Array.isArray(outs.reasons) ? outs.reasons : [];
  const reasons = raw.map((r: any) => (typeof r === 'string' ? r : r?.code ?? r?.ruleCode ?? null)).filter(Boolean).map(String);
  const outcome = o.outcome ?? outs.outcome ?? null;
  return { outcome: outcome == null ? null : String(outcome), reasons, get: (f: string) => (f in outs ? outs[f] : o[f]) };
}

export const num = (v: any): number | null => {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && /^\s*-?\d+(\.\d+)?\s*$/.test(v)) return Number(v);
  return null;
};

/** Cut points from a sample: numbers into up to 10 bins at deciles; text keeps the 15 most common values. */
export function cutFrom(sample: any[]): Cut | null {
  const vals = sample.filter(v => v !== null && v !== undefined && v !== '');
  if (!vals.length) return null;
  const nums = vals.map(num).filter((x): x is number => x !== null);
  if (nums.length >= vals.length * 0.9 && new Set(nums).size > 3) {
    const s = nums.sort((a, b) => a - b);
    const edges: number[] = [];
    for (let i = 1; i < 10; i++) {
      const e = s[Math.min(s.length - 1, Math.floor((i * s.length) / 10))];
      if (!edges.length || e > edges[edges.length - 1]) edges.push(e);
    }
    // the first decile can equal the minimum: drop an edge nothing falls below
    while (edges.length && edges[0] <= s[0]) edges.shift();
    return { kind: 'num', edges };
  }
  const count = new Map<string, number>();
  for (const v of vals) { const k = String(v).slice(0, 40); count.set(k, (count.get(k) || 0) + 1); }
  return { kind: 'cat', values: [...count.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([k]) => k) };
}

/** The bin a value falls in: '0'…'n' for numbers (0 = below the first edge), the value for text, 'missing', 'other'. */
export function binOf(cut: Cut, v: any): string {
  if (v === null || v === undefined || v === '') return MISSING;
  if (cut.kind === 'num') {
    const x = num(v); if (x === null) return OTHER;
    let i = 0; while (i < cut.edges.length && x >= cut.edges[i]) i++;
    return String(i);
  }
  const k = String(v).slice(0, 40);
  return cut.values.includes(k) ? k : OTHER;
}

/** Every bin of a cut, in display order, with a label in words. */
export function binLabels(cut: Cut): { bin: string; label: string }[] {
  const f = (x: number) => (Math.abs(x) >= 1000 ? Math.round(x).toLocaleString('en-US') : String(Math.round(x * 100) / 100));
  if (cut.kind === 'num') {
    const e = cut.edges;
    if (!e.length) return [{ bin: '0', label: 'All values' }];
    return [{ bin: '0', label: `below ${f(e[0])}` }, ...e.map((x, i) => ({ bin: String(i + 1), label: i + 1 < e.length ? `${f(x)} to ${f(e[i + 1])}` : `${f(x)} and above` }))];
  }
  return cut.values.map(v => ({ bin: v, label: v }));
}

/**
 * Population stability index between two binned counts: Σ (a − e) · ln(a / e) over shares.
 * Empty bins count as 0.0001 so a bin that appears or disappears adds a large but finite amount.
 * Under 0.1 stable, 0.1–0.25 worth watching, over 0.25 shifted (the usual credit-risk reading).
 */
export function psi(actual: Bins, expected: Bins): number | null {
  const ta = Object.values(actual).reduce((s, x) => s + x, 0);
  const te = Object.values(expected).reduce((s, x) => s + x, 0);
  if (!ta || !te) return null;
  const eps = 1e-4; let s = 0;
  for (const k of new Set([...Object.keys(actual), ...Object.keys(expected)])) {
    const a = Math.max((actual[k] || 0) / ta, eps), e = Math.max((expected[k] || 0) / te, eps);
    s += (a - e) * Math.log(a / e);
  }
  return Math.round(s * 10000) / 10000;
}

/** Fewer decisions than this on either side move PSI by themselves, and are too few to cut bands from. */
export const ENOUGH = 200;
export const countIn = (b: Bins) => Object.values(b).reduce((s, x) => s + x, 0);
export const verdict = (v: number | null, few = false) => (v === null ? 'No data' : few ? 'Few decisions' : v < 0.1 ? 'Stable' : v <= 0.25 ? 'Watch' : 'Shifted');

/** What counts as a bad outcome when the caller sends a word instead of bad: true. */
export const isBad = (outcome: any, bad?: any) => {
  if (typeof bad === 'boolean') return bad;
  return /^(bad|default(ed)?|delinquent|dpd\d*\+?|charge[- ]?off|written[- ]?off|fraud|loss|1|true|yes)$/i.test(String(outcome ?? '').trim());
};
/** An outcome word that is known: true for bad, false for good, null for any other word. */
export const outcomeWord = (outcome: any): boolean | null => (isBad(outcome) ? true : /^(good|paid([ -](off|up|in full))?|repaid|performing|current|no[nt]?[ -]?default(ed)?|0|false|no)$/i.test(String(outcome ?? '').trim()) ? false : null);

/** The field that says who turned bad in rows of the past: by its name (as the Studio picks it, components/simulation/run-fields.ts), and every value is a known word. */
export function badField(rows: Record<string, any>[]): string | null {
  const values = new Map<string, any[]>(); for (const r of rows) for (const [k, v] of Object.entries(r)) if (v !== null && v !== undefined && v !== '') (values.get(k) || values.set(k, []).get(k)!).push(v);
  const known = [...values].filter(([, vs]) => vs.every(v => outcomeWord(v) !== null)).map(([k]) => k); const like = (re: RegExp) => known.find(k => re.test(k.split('.').pop()!.replace(/([a-z\d])([A-Z])/g, '$1_$2')));
  return like(/^bad_?flag$/i) || like(/(^|[_ ])(bad|default(ed)?|delinquent)([_ ]|$)/i) || null;
}
/** The share that turned bad in each band, of the bands with enough rows to say it. */
export function badRates(rows: { score: any; bad: any }[], cut: Cut, least = 20): Record<string, number> {
  const n: Bins = {}, bad: Bins = {}; for (const r of rows) { const w = outcomeWord(r.bad); if (w === null) continue; const b = binOf(cut, r.score); n[b] = (n[b] || 0) + 1; if (w) bad[b] = (bad[b] || 0) + 1; }
  return Object.fromEntries(Object.keys(n).filter(b => b !== MISSING && b !== OTHER && n[b] >= least).map(b => [b, Math.round(((bad[b] || 0) / n[b]) * 10000) / 10000]));
}

/** One line of a list of outcomes: the decision it names and what happened, or why it cannot be read. */
export interface OutcomeLine { row: number; key: string; outcome: string; bad: boolean; date?: string; why?: string }
/** The text of a cell of a workbook (migrate/excel.ts). */
const cellSays = (c: any): string => (c === null || c === undefined ? '' : typeof c === 'object' ? ('date' in c ? String(c.date) : 'value' in c ? cellSays(c.value) : '') : String(c).trim());
export function outcomeLine(row: number, name: any, word: any, flag: any, date: any): OutcomeLine {
  const key = cellSays(name), outcome = cellSays(word), said = cellSays(flag), day = cellSays(date);
  const bad = said ? (/^y$/i.test(said) ? true : /^n$/i.test(said) ? false : outcomeWord(said)) : outcomeWord(outcome);
  const why = !key ? 'No decision is named' : !outcome && !said ? 'No outcome' : bad === null ? `"${said || outcome}" is not known as good or bad` : undefined;
  return { row, key, outcome: outcome || (bad ? 'bad' : 'good'), bad: !!bad, ...(day && { date: day }), ...(why && { why }) };
}
/** The lines of a sheet whose first filled row names the columns. `matchBy` = the input field that names the decision, else its number does. */
export function outcomeLines(rows: any[][], matchBy = ''): OutcomeLine[] {
  const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '');
  const top = rows.findIndex(r => r.some(c => cellSays(c))); if (top < 0) throw new ValidationError('The file is empty');
  const heads = rows[top].map(c => plain(cellSays(c))); const at = (...names: string[]) => names.map(n => heads.indexOf(plain(n))).find(i => i >= 0) ?? -1;
  const key = matchBy ? at(matchBy, matchBy.split('.').pop()!) : at('Decision number', 'Decision ID', 'Decision no', 'Decision', 'Execution ID', 'Request ID');
  const word = at('Outcome', 'Result', 'Status'), flag = at('Bad', 'Is bad', 'Bad flag'), date = at('Date', 'Outcome date', 'As of', 'As of date');
  if (key < 0) throw new ValidationError(`The file has no column "${matchBy || 'Decision number'}"`);
  if (word < 0 && flag < 0) throw new ValidationError('The file has no column "Outcome" or "Bad"');
  return rows.flatMap((r, i) => (i <= top || !r.some(c => cellSays(c)) ? [] : [outcomeLine(i + 1, r[key], r[word], r[flag], r[date])]));
}

// The columns of a rollup (decision_rollups): totals, and maps that count by name. A new map is one name here (and its column):
// emptyRollup, mergeRollup, fold and rebuild (decision-monitor.ts) all go by these lists.
const TOTALS = { n: 0, errors: 0, approved: 0, limitSum: 0, limitN: 0 };
const MAPS = { outcomes: {} as Bins, reasons: {} as Bins, score: {} as Bins, fields: {} as Record<string, Bins>, limits: {} as Bins, segments: {} as Record<string, Bins> };
/** The maps of a rollup that count by name, some of them a level deeper (fields: per field and bin). */
export const COUNT_MAPS = Object.keys(MAPS) as (keyof typeof MAPS)[];
/** Those sorted by the cut points of the profile: they say nothing any more once the cut points change. */
const CUT_MAPS: (keyof typeof MAPS)[] = ['score', 'fields'];
const emptied = (names: (keyof typeof MAPS)[]) => Object.fromEntries(names.map(k => [k, {}]));
/** What rebuild leaves of them in hours whose decisions are gone. */
export const emptyCuts = () => emptied(CUT_MAPS);

/** Hourly rollup of one decision. */
export type Rollup = typeof TOTALS & typeof MAPS;
export const emptyRollup = (): Rollup => ({ ...TOTALS, ...emptied(COUNT_MAPS) }) as Rollup;

/** The score of one decision: a word the decision answered, else the field the caller sent (a score worked out elsewhere). */
export function scoreOf(field: string, input: any, output: any): any {
  const v = answer(output).get(field);
  return v !== undefined && v !== null && v !== '' ? v : flatten(inputOf(input))[field];
}

export interface Profile { scoreField: string | null; limitField: string | null; approveOutcomes: string[]; keyFields: string[]; cuts: Record<string, Cut> }

/** Decisions that broke a limit, whichever: one that broke two of them is one decision. */
export const ANY_LIMIT = '(any)';
/** limits: the ids of the limits it broke (limits-run.ts). */
export function addDecision(r: Rollup, p: Profile, input: any, output: any, failed: boolean, limits: string[] = []) {
  r.n++;
  if (failed) { r.errors++; return; }
  for (const id of new Set(limits.length ? [...limits, ANY_LIMIT] : [])) r.limits[id] = (r.limits[id] || 0) + 1;
  const a = answer(output);
  const oc = a.outcome ?? 'No outcome';
  r.outcomes[oc] = (r.outcomes[oc] || 0) + 1;
  if (p.approveOutcomes.some(x => x.toLowerCase() === oc.toLowerCase())) r.approved++;
  for (const c of a.reasons.length ? a.reasons : ['(none)']) r.reasons[c] = (r.reasons[c] || 0) + 1;
  if (p.limitField) { const l = num(a.get(p.limitField)); if (l !== null) { r.limitSum += l; r.limitN++; } }
  if (p.scoreField && p.cuts.__score) { const b = binOf(p.cuts.__score, scoreOf(p.scoreField, input, output)); r.score[b] = (r.score[b] || 0) + 1; }
  const flat = flatten(inputOf(input));
  for (const f of p.keyFields) {
    const cut = p.cuts[f]; if (!cut) continue;
    const b = binOf(cut, flat[f]);
    (r.fields[f] ||= {})[b] = (r.fields[f][b] || 0) + 1;
  }
}

/** Adds the counts of b to a, at any depth. */
function addCounts(a: any, b: any) {
  for (const [k, v] of Object.entries(b || {})) { if (v && typeof v === 'object') addCounts(a[k] ||= {}, v); else a[k] = (a[k] || 0) + Number(v || 0); }
}
/** Adds b to a. b can be a row of decision_rollups, or figures kept before a map was there. */
export function mergeRollup(a: Rollup, b: Partial<Rollup>) {
  for (const k of Object.keys(TOTALS) as (keyof typeof TOTALS)[]) a[k] += Number(b[k] || 0);
  for (const k of COUNT_MAPS) addCounts(a[k], b[k]);
  return a;
}

/** Expected rates of the old bands carried to new ones: each new band gets the average over the values in it, and none when one of them came from a band without a rate. */
export function carryRates(values: any[], from: Cut, to: Cut, rates: Record<string, number>): Record<string, number> {
  const sum: Bins = {}, n: Bins = {}, open = new Set<string>();
  for (const v of values) { const b = binOf(to, v), r = rates[binOf(from, v)]; if (typeof r !== 'number') { open.add(b); continue; } sum[b] = (sum[b] || 0) + r; n[b] = (n[b] || 0) + 1; }
  return Object.fromEntries(Object.keys(n).filter(b => !open.has(b)).map(b => [b, Math.round((sum[b] / n[b]) * 10000) / 10000]));
}

/** A field that names one case (application_id, customerNo): every value is its own, so its distribution says nothing. */
export const isIdentifier = (k: string) => /(^|[._-])(id|no|number|ref)$/i.test(k) || /[a-z](Id|ID|No|Number|Ref)$/.test(k) || /(^|\.)(requestid|traceid|citizen.?id)$/i.test(k);

/** Fields worth watching from a sample of flattened inputs: numbers and short code lists, not ids or free text. */
export function pickKeyFields(samples: Record<string, any>[], max = 10): string[] {
  const keys = new Map<string, any[]>();
  for (const s of samples) for (const [k, v] of Object.entries(s)) (keys.get(k) || keys.set(k, []).get(k)!).push(v);
  const out: { k: string; w: number }[] = [];
  for (const [k, vs] of keys) {
    if (isIdentifier(k) || /(^|\.)(product|name|email|phone)$/i.test(k)) continue;
    const present = vs.filter(v => v !== null && v !== undefined && v !== '');
    if (present.length < samples.length * 0.5) continue;
    const nums = present.filter(v => num(v) !== null);
    const distinct = new Set(present.map(String)).size;
    if (nums.length === present.length && distinct > 3) out.push({ k, w: 2 });
    else if (distinct === present.length && distinct > 4) continue;      // texts that are all different name the case
    else if (distinct >= 2 && distinct <= 15) out.push({ k, w: 1 });
  }
  return out.sort((a, b) => b.w - a.w).slice(0, max).map(x => x.k);
}
