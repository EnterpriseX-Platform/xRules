// Pure helpers for decision monitoring: reading a decision record, binning values, PSI/CSI.
// No database here so the arithmetic is tested on its own (see __tests__/drift.test.ts).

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

export function addBins(a: Bins, b: Bins | null | undefined) { for (const [k, v] of Object.entries(b || {})) a[k] = (a[k] || 0) + Number(v || 0); return a; }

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

export const verdict = (v: number | null) => (v === null ? 'No data' : v < 0.1 ? 'Stable' : v <= 0.25 ? 'Watch' : 'Shifted');

/** What counts as a bad outcome when the caller sends a word instead of bad: true. */
export const isBad = (outcome: any, bad?: any) => {
  if (typeof bad === 'boolean') return bad;
  return /^(bad|default(ed)?|delinquent|dpd\d*\+?|charge[- ]?off|written[- ]?off|fraud|loss|1|true|yes)$/i.test(String(outcome ?? '').trim());
};

/** Hourly rollup of one decision. */
export interface Rollup { n: number; errors: number; approved: number; limitSum: number; limitN: number; outcomes: Bins; reasons: Bins; score: Bins; fields: Record<string, Bins> }
export const emptyRollup = (): Rollup => ({ n: 0, errors: 0, approved: 0, limitSum: 0, limitN: 0, outcomes: {}, reasons: {}, score: {}, fields: {} });

/** The score of one decision: a word the decision answered, else the field the caller sent (a score worked out elsewhere). */
export function scoreOf(field: string, input: any, output: any): any {
  const v = answer(output).get(field);
  return v !== undefined && v !== null && v !== '' ? v : flatten(inputOf(input))[field];
}

export interface Profile { scoreField: string | null; limitField: string | null; approveOutcomes: string[]; keyFields: string[]; cuts: Record<string, Cut> }

export function addDecision(r: Rollup, p: Profile, input: any, output: any, failed: boolean) {
  r.n++;
  if (failed) { r.errors++; return; }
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

export function mergeRollup(a: Rollup, b: Partial<Rollup>) {
  a.n += b.n || 0; a.errors += b.errors || 0; a.approved += b.approved || 0; a.limitSum += b.limitSum || 0; a.limitN += b.limitN || 0;
  addBins(a.outcomes, b.outcomes); addBins(a.reasons, b.reasons); addBins(a.score, b.score);
  for (const [f, bins] of Object.entries(b.fields || {})) addBins(a.fields[f] ||= {}, bins);
  return a;
}

/** Fields worth watching from a sample of flattened inputs: numbers and short code lists, not ids or free text. */
export function pickKeyFields(samples: Record<string, any>[], max = 10): string[] {
  const keys = new Map<string, any[]>();
  for (const s of samples) for (const [k, v] of Object.entries(s)) (keys.get(k) || keys.set(k, []).get(k)!).push(v);
  const out: { k: string; w: number }[] = [];
  for (const [k, vs] of keys) {
    if (/(^|\.)(id|product|name|requestid|traceid|email|phone|citizen.?id)$/i.test(k)) continue;
    const present = vs.filter(v => v !== null && v !== undefined && v !== '');
    if (present.length < samples.length * 0.5) continue;
    const nums = present.filter(v => num(v) !== null);
    const distinct = new Set(present.map(String)).size;
    if (nums.length === present.length && distinct > 3) out.push({ k, w: 2 });
    else if (distinct >= 2 && distinct <= 15) out.push({ k, w: 1 });
  }
  return out.sort((a, b) => b.w - a.w).slice(0, max).map(x => x.k);
}
