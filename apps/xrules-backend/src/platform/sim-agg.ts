// Large-scale simulation: what one slice of rows adds up to, decided by version A and version B of a topic.
// Pure functions shared by the worker threads (which aggregate a slice) and the run (which merges chunks).
import { limitsIn, type Limit } from './limits-run.js';
import { matches, namedKey, OTHERS, type NamedSegment } from './segment-match.js';

export interface SimSpec {
  topicId: string; overridesA: Record<string, any>; overridesB: Record<string, any>;
  /** version A / B is what is live: the approved versions it runs, with their variables and flows */
  planA?: any; planB?: any;
  /** the limits in force when the run was started */
  limits?: Limit[];
  /** the day every row is decided for, instead of its own */
  decisionDate?: string | null;
  approve: string[]; lineField: string | null; riskField: string | null; /** the yearly interest rate */ rateField?: string | null;
  segments: { field: string; bands?: number[] }[]; /** segments of the project, as they were when the run was started */ named?: NamedSegment[]; mask: string[]; samplesPerSlice: number;
}
/** rev: limit × interest rate, el: limit × chance of going bad, of the approved rows that have both; N: how many those are; limits: per limit how many decisions broke it; turned: how many a limit changed */
export interface Side { approved: number; line: number; lineN: number; rev: number; revN: number; el: number; elN: number; errors: number; outcomes: Record<string, number>; reasons: Record<string, number>; top: Record<string, number>; limits: Record<string, number>; turned: number }
/** a segment value: rows, and per version approved, limit and loss proxy */
export interface SegCell { n: number; ap: number[]; line: number[]; el: number[] }
/** version k against the first: approved → declined, declined → approved, outcome changed */
export interface Swap { ad: number; da: number; changed: number }
export interface Agg { n: number; ms: number; v: Side[]; sw: Swap[]; seg: Record<string, Record<string, SegCell>> }
export interface Sample { idx: number; dir: 'ad' | 'da'; vs?: number; input: any; a: Pick1; b: Pick1; all?: Pick1[] }
type Pick1 = { outcome: any; reason: any; line: number | null; reasons: string[] }

export const emptySide = (): Side => ({ approved: 0, line: 0, lineN: 0, rev: 0, revN: 0, el: 0, elN: 0, errors: 0, outcomes: {}, reasons: {}, top: {}, limits: {}, turned: 0 });
export const emptyAgg = (k = 2): Agg => ({ n: 0, ms: 0, v: Array.from({ length: k }, emptySide), sw: Array.from({ length: k }, () => ({ ad: 0, da: 0, changed: 0 })), seg: {} });

export const getPath = (o: any, p: string) => { let v = o; for (const k of p.split('.')) { if (v == null) return undefined; v = v[k]; } return v; };
const num = (v: any): number | null => { const x = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN; return Number.isFinite(x) ? x : null; };
/** a share: 16 and 0.16 both mean 16% (the engine reads it the same way: share in sim/agg.rs) */
const share = (v: any): number | null => { const x = num(v); return x !== null && x > 1 ? x / 100 : x; };
const add = (m: Record<string, number>, k: string, by = 1) => { m[k] = (m[k] || 0) + by; };

/** The words of a field name, "homePhone" and "home_phone" as "home phone"; and as it is written, for a name in one piece ("IDnumber"). */
const spelt = (k: string) => [k.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z])([A-Z][a-z])/g, '$1 $2'), k].map(x => x.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim());
/** Found wherever they stand in a heading, whatever is around them (CUSTNAMEENG, ACCOUNTNOFROM). A heading that only looks like one ("Product name") is hidden
 *  too: a value that is hidden for nothing can be asked for, one that was shown cannot be taken back. */
const PERSONAL = /name|idcard|citizen|nationalid|passport|phone|mobile|email|address|accountno|accountnumber|taxid|contactnumber|birth/;
/** Too short to be looked for inside other words. */
const PERSONAL_WORDS = /\b(tel|(tel|contact|id) ?(no|number)s?)\d*\b|\bdob\b/;
/** the same in Thai: name (also surname; its letters stand in "credit" too), telephone, mobile, number (of a telephone), e-mail, address, citizen, card number, passport, account number,
 *  taxpayer, day of birth; not the day something happened */
const THAI = /ชื่อ|นามสกุล|โทร|มือถือ|เบอร์|อีเมล|ที่อยู่|ประชาชน|ปชช|เลข(ที่)?บัตร|หนังสือเดินทาง|เลข(ที่)?บัญชี|ผู้เสียภาษี|(วัน|ปี)เกิด/, THAI_THINGS = /วันเกิดเหตุ/g;
/** a person by what he is (borrower, applicant, guarantor): holds a name when it is the whole heading and no object with fields of its own ("Borrower", not "Borrower income") */
const PERSON = /^(co ?)?borrowers? ?\d*$/, THAI_PERSON = /^ผู้(กู้|ขอกู้|ค้ำ(ประกัน)?)(ร่วม|หลัก|เงิน)*\d*$/;
const hasFields = (v: any): boolean => (Array.isArray(v) ? v.some(hasFields) : !!v && typeof v === 'object');
/** a field that holds personal data, by its name (applicantName, id_card, e-mail, homePhone …) and, where it is known, its value; the engine uses the same test (is_personal_key in sim/agg.rs) */
export function isPersonalKey(k: string, v?: any): boolean {
  const en = spelt(k), th = k.normalize('NFC').replace(/[\s_.-]/g, '');
  return PERSONAL.test(k.toLowerCase().replace(/[^a-z0-9]/g, '')) || en.some(x => PERSONAL_WORDS.test(x)) || THAI.test(th.replace(THAI_THINGS, ' ')) || ((en.some(x => PERSON.test(x)) || THAI_PERSON.test(th)) && !hasFields(v));
}
/** Personal data never shows in a sample: the dataset's own personal fields, the run's list and anything named like one. */
export function maskRow(v: any, extra: Set<string>): any {
  if (Array.isArray(v)) return v.map(x => maskRow(x, extra));
  if (!v || typeof v !== 'object') return v;
  const o: any = {};
  for (const [k, x] of Object.entries(v)) o[k] = extra.has(k.toLowerCase()) || isPersonalKey(k, x) ? (x == null || x === '' ? x : '••••') : maskRow(x, extra);
  return o;
}

export function bandOf(v: any, bands?: number[]): string {
  if (v === undefined || v === null || v === '') return '(blank)';
  const x = num(v);
  if (bands?.length && x !== null) {
    if (x < bands[0]) return `< ${fmt(bands[0])}`;
    for (let i = 1; i < bands.length; i++) if (x < bands[i]) return `${fmt(bands[i - 1])} to < ${fmt(bands[i])}`;
    return `≥ ${fmt(bands[bands.length - 1])}`;
  }
  return String(typeof v === 'object' ? JSON.stringify(v) : v).slice(0, 60);
}
/** where a band starts, to list bands low to high (null: not a band) */
const bandKey = (v: string): number | null => { if (v.startsWith('< ')) return -Infinity; const m = v.match(/^(≥ )?(-?[\d,.]+)( to < |$)/); return m ? Number(m[2].replace(/,/g, '')) : null; };
const fmt = (x: number) => (Math.abs(x) >= 1000 ? Math.round(x).toLocaleString('en-US') : String(Math.round(x * 100) / 100));

/** Decide a slice both ways and add it up (the API's own path: two versions). */
export async function aggregateSlice(spec: SimSpec, A: { decide: (i: any, o?: any) => Promise<{ output: any; trace?: any[] }> }, B: typeof A, rows: any[], base: number): Promise<{ agg: Agg; samples: Sample[] }> {
  const agg = emptyAgg(2); const samples: Sample[] = [];
  const ok = new Set(spec.approve.map(x => x.toLowerCase()));
  const mask = new Set(spec.mask.map(x => x.toLowerCase()));
  let sad = 0, sda = 0;
  const t0 = performance.now();
  for (let k = 0; k < rows.length; k++) {
    const input = rows[k] || {};
    const sides: { o: any; approved: boolean; line: number | null; risk: number | null }[] = [];
    for (const [c, side] of [[A, agg.v[0]], [B, agg.v[1]]] as const) {
      let o: any = null;
      try { const r = await c.decide(input, { lines: false }); o = r.output || {}; const { limits, turnedBy } = limitsIn(r.trace); for (const id of limits || []) add(side.limits, id); if (turnedBy) side.turned++; } catch { side.errors++; }
      const outcome = o ? (o.outcome == null || o.outcome === '' ? '(none)' : String(o.outcome)) : '(error)';
      const approved = !!o && ok.has(outcome.toLowerCase());
      const line = spec.lineField ? num(getPath(o, spec.lineField) ?? getPath(input, spec.lineField)) : null;
      const rate = spec.rateField ? share(getPath(o, spec.rateField) ?? getPath(input, spec.rateField)) : null;
      const risk = spec.riskField ? share(getPath(o, spec.riskField) ?? getPath(input, spec.riskField)) : null;
      add(side.outcomes, outcome);
      if (o) { add(side.top, String(o.reason ?? '(no reason)')); for (const r of Array.isArray(o.reasons) ? o.reasons : []) add(side.reasons, String(r)); }
      if (approved) {
        side.approved++;
        if (line !== null) { side.line += line; side.lineN++; if (rate !== null) { side.rev += line * rate; side.revN++; } if (risk !== null) { side.el += line * risk; side.elN++; } }
      }
      sides.push({ o, approved, line, risk });
    }
    const [a, b] = sides;
    agg.n++;
    const dir = a.approved && !b.approved ? 'ad' : !a.approved && b.approved ? 'da' : null;
    if (dir === 'ad') agg.sw[1].ad++; else if (dir === 'da') agg.sw[1].da++;
    if (String(a.o?.outcome) !== String(b.o?.outcome)) agg.sw[1].changed++;
    const count = (field: string, value: string) => {
      const m = (agg.seg[field] ||= {}); const c = (m[value] ||= { n: 0, ap: [0, 0], line: [0, 0], el: [0, 0] });
      c.n++;
      sides.forEach((x, i) => { if (x.approved) { c.ap[i]++; c.line[i] += x.line || 0; c.el[i] += (x.line || 0) * (x.risk || 0); } });
    };
    for (const s of spec.segments) count(s.field, bandOf(s.field.startsWith('out.') ? getPath(a.o, s.field.slice(4)) : getPath(input, s.field), s.bands));
    for (const s of spec.named || []) count(namedKey(s), matches(s.rules, input) ? s.name : OTHERS);
    if (dir && (dir === 'ad' ? sad : sda) < spec.samplesPerSlice) {
      if (dir === 'ad') sad++; else sda++;
      const pick = (x: typeof a): Pick1 => ({ outcome: x.o?.outcome ?? null, reason: x.o?.reason ?? null, line: x.line, reasons: Array.isArray(x.o?.reasons) ? x.o.reasons.map(String) : [] });
      samples.push({ idx: base + k, dir, vs: 1, input: maskRow(input, mask), a: pick(a), b: pick(b), all: [pick(a), pick(b)] });
    }
  }
  agg.ms = performance.now() - t0;
  return { agg, samples };
}

const mergeMap = (to: Record<string, number>, from: Record<string, number>) => { for (const [k, v] of Object.entries(from || {})) to[k] = (to[k] || 0) + v; };
const mergeSide = (to: Side, f: Side) => { to.approved += f.approved; to.line += f.line; to.lineN += f.lineN; to.rev += f.rev || 0; to.revN += f.revN || 0; /* a part kept before revenue was counted has none */ to.el += f.el; to.elN += f.elN; to.errors += f.errors; mergeMap(to.outcomes, f.outcomes); mergeMap(to.reasons, f.reasons); mergeMap(to.top, f.top); mergeMap(to.limits, f.limits); to.turned += f.turned || 0; };
export function mergeAgg(to: Agg, f: Agg): Agg {
  to.n += f.n; to.ms += f.ms;
  (f.v || []).forEach((s, i) => { to.v[i] ||= emptySide(); mergeSide(to.v[i], s); });
  (f.sw || []).forEach((s, i) => { const t = (to.sw[i] ||= { ad: 0, da: 0, changed: 0 }); t.ad += s.ad; t.da += s.da; t.changed += s.changed; });
  for (const [field, m] of Object.entries(f.seg || {})) {
    const t = (to.seg[field] ||= {});
    for (const [k, c] of Object.entries(m)) {
      const x = (t[k] ||= { n: 0, ap: c.ap.map(() => 0), line: c.ap.map(() => 0), el: c.ap.map(() => 0) });
      x.n += c.n; c.ap.forEach((_, i) => { x.ap[i] = (x.ap[i] || 0) + c.ap[i]; x.line[i] = (x.line[i] || 0) + c.line[i]; x.el[i] = (x.el[i] || 0) + c.el[i]; });
    }
  }
  return to;
}

/** The figures people read: per version rates, averages, revenue (limit × yearly interest rate), expected loss (limit × chance of going bad × `lgd`, the
 *  share lost when it does) and profit, the one less the other; swaps of each version against the first; segments sorted (bands low to high); reasons by count.
 *  noRate / noRisk: approved rows that are not in the revenue / the loss, because they have no limit or no rate / chance. */
export function summarise(g: Agg, hasRisk: boolean, hasRate = false, lgd = 1) {
  const side = (s: Side) => {
    // nobody approved: nothing earned and nothing lost; approved rows without a value: not known
    const revenue = hasRate && (s.revN || !s.approved) ? s.rev : null, expectedLoss = hasRisk && (s.elN || !s.approved) ? s.el * lgd : null;
    return { approved: s.approved, approvalRate: g.n ? s.approved / g.n : 0, avgLine: s.lineN ? s.line / s.lineN : null, totalLine: s.line,
      revenue, expectedLoss, profit: revenue !== null && expectedLoss !== null ? revenue - expectedLoss : null, lossRate: hasRisk && s.line ? (s.el * lgd) / s.line : null,
      noRate: hasRate ? s.approved - s.revN : 0, noRisk: hasRisk ? s.approved - s.elN : 0, errors: s.errors, outcomes: s.outcomes, limits: s.limits, turned: s.turned };
  };
  const segments = Object.entries(g.seg).map(([field, m]) => {
    const rows = Object.entries(m).map(([value, c]) => ({ value, n: c.n, rates: c.ap.map(a => (c.n ? a / c.n : 0)), avgLines: c.ap.map((a, i) => (a ? c.line[i] / a : null)), losses: c.el.map(x => (hasRisk ? x * lgd : null)) }))
      .sort((x, y) => { const kx = bandKey(x.value), ky = bandKey(y.value); return kx !== null && ky !== null ? kx - ky : y.n - x.n; });
    const top = rows.slice(0, 40); const rest = rows.slice(40);
    if (rest.length) { const n = rest.reduce((s, r) => s + r.n, 0); top.push({ value: `Other (${rest.length} values)`, n, rates: rest[0].rates.map((_, i) => rest.reduce((s, r) => s + r.rates[i] * r.n, 0) / n), avgLines: rest[0].rates.map(() => null), losses: rest[0].rates.map(() => null) }); }
    return { field, rows: top };
  });
  const codes = Array.from(new Set(g.v.flatMap(s => [...Object.keys(s.reasons), ...Object.keys(s.top)])));
  const reasons = codes.map(code => ({ code, raised: g.v.map(s => s.reasons[code] || 0), top: g.v.map(s => s.top[code] || 0) }))
    .sort((x, y) => Math.max(...y.raised, ...y.top) - Math.max(...x.raised, ...x.top));
  return { rows: g.n, versions: g.v.map(side), swaps: g.sw.map((s, i) => ({ vs: i, approvedToDeclined: s.ad, declinedToApproved: s.da, outcomeChanged: s.changed })).slice(1), segments, reasons };
}
