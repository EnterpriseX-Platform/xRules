// Adaptive model learner (no database): naive Bayes over binned predictors, updated one outcome at a time —
// the same idea as Pega ADM. Each predictor keeps positive / negative counts per bin; the propensity is the prior
// odds times the likelihood ratio of every active predictor's bin. Model AUC is measured prequentially (each outcome
// is scored before the model learns from it), which gives the learning curve.

export type Predictor = { name: string; path?: string; type?: 'numeric' | 'symbolic'; cuts?: number[] };
export type BinCount = { pos: number; neg: number };
export type State = {
  pos: number; neg: number;
  bins: Record<string, Record<string, BinCount>>;
  // last scored outcomes (score before learning, 1 = positive) for the model AUC
  recent: [number, number][];
  curve: { n: number; auc: number | null; rate: number }[];
};

export const emptyState = (): State => ({ pos: 0, neg: 0, bins: {}, recent: [], curve: [] });
const RECENT = 1000;
const MIN_ACTIVE = 0.52; // a predictor below this AUC does not take part (as ADM's activity threshold)
const MIN_EVIDENCE = 20;

// flat dotted keys ("Application.AgeInYear") as the PoC data has them, else a nested path
export const get = (o: any, path: string) => (o && Object.prototype.hasOwnProperty.call(o, path) ? o[path] : path.split('.').reduce((a, k) => (a == null ? undefined : a[k]), o));

/** The bin a value falls in: "<c0", "c0–c1", … "≥cn" for numbers, the value itself for symbols, "Missing" when absent. */
export function binOf(p: Predictor, input: any): string {
  const v = get(input, p.path || p.name);
  if (v == null || v === '') return 'Missing';
  if ((p.type || (Array.isArray(p.cuts) ? 'numeric' : 'symbolic')) === 'numeric') {
    const n = Number(v); if (!Number.isFinite(n)) return 'Missing';
    const c = [...(p.cuts || [])].sort((a, b) => a - b);
    if (!c.length) return 'All';
    if (n < c[0]) return `<${c[0]}`;
    for (let i = 1; i < c.length; i++) if (n < c[i]) return `${c[i - 1]}–${c[i]}`;
    return `≥${c[c.length - 1]}`;
  }
  return String(v);
}

/** AUC of a list of (score, label) pairs; ties count half. Null when one class is missing. */
export function auc(pairs: [number, number][]): number | null {
  const P = pairs.filter(p => p[1] === 1).length, N = pairs.length - P;
  if (!P || !N) return null;
  const s = [...pairs].sort((a, b) => a[0] - b[0]);
  let rankSum = 0;
  for (let i = 0; i < s.length;) {
    let j = i; while (j < s.length && s[j][0] === s[i][0]) j++;
    const avg = (i + j + 1) / 2; // ranks i+1..j
    for (let k = i; k < j; k++) if (s[k][1] === 1) rankSum += avg;
    i = j;
  }
  return (rankSum - (P * (P + 1)) / 2) / (P * N);
}

/** AUC of one predictor from its bin counts (bins ordered by their positive rate). */
export function binAuc(bins: Record<string, BinCount>): number | null {
  const b = Object.values(bins).filter(x => x.pos + x.neg > 0);
  const P = b.reduce((a, x) => a + x.pos, 0), N = b.reduce((a, x) => a + x.neg, 0);
  if (!P || !N) return null;
  b.sort((x, y) => x.pos / (x.pos + x.neg) - y.pos / (y.pos + y.neg));
  let negBelow = 0, sum = 0;
  for (const x of b) { sum += x.pos * (negBelow + x.neg / 2); negBelow += x.neg; }
  const a = sum / (P * N);
  return Math.max(a, 1 - a);
}

const ratio = (c: BinCount | undefined, s: State, nb: number) => {
  const pos = (c?.pos || 0) + 1, neg = (c?.neg || 0) + 1; // Laplace
  return Math.log(pos / (s.pos + nb)) - Math.log(neg / (s.neg + nb));
};

export function isActive(s: State, p: Predictor): boolean {
  const bins = s.bins[p.name] || {};
  const a = binAuc(bins);
  return s.pos >= MIN_EVIDENCE / 4 && s.pos + s.neg >= MIN_EVIDENCE && a != null && a >= MIN_ACTIVE;
}

/** Propensity of a positive outcome for one input, with what each predictor added. */
export function score(s: State, predictors: Predictor[], input: any, prior = 0.05) {
  const n = s.pos + s.neg;
  // until there is evidence the prior answers, then the observed rate takes over (smoothed)
  const base = (s.pos + prior * 10) / (n + 10);
  let logit = Math.log(base / (1 - base));
  const parts: { predictor: string; bin: string; weight: number }[] = [];
  for (const p of predictors) {
    if (!isActive(s, p)) continue;
    const bins = s.bins[p.name] || {}; const bin = binOf(p, input);
    const w = ratio(bins[bin], s, Math.max(1, Object.keys(bins).length));
    logit += w; parts.push({ predictor: p.name, bin, weight: Math.round(w * 1000) / 1000 });
  }
  const pr = 1 / (1 + Math.exp(-logit));
  return { propensity: pr, evidence: n, parts };
}

/** Learn one outcome: score it first (for the AUC), then count it. Returns the new state. */
export function learn(s0: State, predictors: Predictor[], input: any, positive: boolean, prior = 0.05): State {
  const s: State = JSON.parse(JSON.stringify(s0));
  const before = score(s, predictors, input, prior).propensity;
  for (const p of predictors) {
    const b = binOf(p, input);
    const bins = (s.bins[p.name] ||= {}); const c = (bins[b] ||= { pos: 0, neg: 0 });
    positive ? c.pos++ : c.neg++;
  }
  positive ? s.pos++ : s.neg++;
  s.recent.push([before, positive ? 1 : 0]); if (s.recent.length > RECENT) s.recent.splice(0, s.recent.length - RECENT);
  const n = s.pos + s.neg;
  // a point on the learning curve every 25 outcomes (and the first few)
  if (n <= 10 || n % 25 === 0) { s.curve.push({ n, auc: round(auc(s.recent.slice(-400))), rate: round(s.pos / n)! }); if (s.curve.length > 400) s.curve.splice(0, 1); }
  return s;
}

const round = (x: number | null) => (x == null ? null : Math.round(x * 10000) / 10000);

/** What the model page shows about each predictor. */
export function predictorReport(s: State, predictors: Predictor[]) {
  return predictors.map(p => {
    const bins = s.bins[p.name] || {};
    const order = Object.keys(bins).sort((a, b) => binSortKey(p, a) - binSortKey(p, b) || a.localeCompare(b));
    return {
      name: p.name, path: p.path || p.name, type: p.type || (p.cuts ? 'numeric' : 'symbolic'),
      auc: round(binAuc(bins)), active: isActive(s, p),
      bins: order.map(k => ({ bin: k, count: bins[k].pos + bins[k].neg, positives: bins[k].pos, rate: round(bins[k].pos / Math.max(1, bins[k].pos + bins[k].neg)) })),
    };
  }).sort((a, b) => (b.auc ?? 0) - (a.auc ?? 0));
}
function binSortKey(p: Predictor, k: string) {
  if (k === 'Missing') return Number.MAX_SAFE_INTEGER;
  if (!p.cuts) return 0;
  const m = k.match(/-?\d+(\.\d+)?/); if (!m) return 0;
  return k.startsWith('<') ? -Number.MAX_SAFE_INTEGER : Number(m[0]);
}

export function summary(s: State) {
  const n = s.pos + s.neg;
  return { outcomes: n, positives: s.pos, rate: n ? round(s.pos / n) : null, auc: round(auc(s.recent.slice(-400))) };
}

/** Outcome words: positive (accepted / good) or negative (rejected / bad). */
export function positiveOf(outcome: string, positives = ['accepted', 'good']): boolean | null {
  const o = String(outcome || '').toLowerCase();
  if (positives.map(x => x.toLowerCase()).includes(o)) return true;
  if (['rejected', 'bad', 'declined', 'ignored', 'no'].includes(o)) return false;
  return null;
}
