// Old answers beside new ones: are two values the same, and which rule gave the answer. A check counts for the rule that last changed
// the value, a reason for the rule that raised it. An old reason that did not come counts for the rule that raises it in another case.
const norm = (v: any) => (v === null || v === undefined || v === '' ? null : typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : v);
/** The codes of a list, or of a text that holds several ("M004:M006", "M004, M006"). */
export const codesIn = (v: any): string[] => Array.from(new Set((Array.isArray(v) ? v : String(v ?? '').split(/[:;,|]/)).map((x: any) => String(x ?? '').trim()).filter(Boolean)));
const codeSet = (v: any) => new Set(codesIn(v).filter(x => /^[A-Z]{1,3}\d{2,4}[A-Z]{0,3}$/.test(x)));
const alike = (A: Set<string>, B: Set<string>) => A.size === B.size && Array.from(A).every(x => B.has(x));
export function sameValue(field: string, got: any, want: any) {
  got = norm(got); want = norm(want);
  if (want === null) return got === null;
  if (got === null) return false;
  if (codeSet(want).size && (/reason|code/i.test(field) || Array.isArray(got))) return alike(codeSet(got), codeSet(want));
  if (Array.isArray(got) && typeof want === 'string') return alike(new Set(codesIn(got)), new Set(codesIn(want)));
  if (typeof want === 'number' || /^-?\d+(\.\d+)?$/.test(String(want))) return Math.abs(Number(got) - Number(want)) < 0.01;
  return String(got).replace(/:\s+/g, ':').toLowerCase() === String(want).replace(/:\s+/g, ':').toLowerCase();
}
const own = (o: any, k: string) => (o !== null && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined);
/** A result by its path, or by the only name that differs in capitals: "Expected limit" asks for "Limit". */
export function getPath(o: any, p: string) {
  const got = own(o, p) ?? String(p).split('.').reduce((x: any, k: string) => own(x, k), o); if (got !== undefined && got !== null) return got;
  const near = Object.keys(o || {}).filter(k => k.toLowerCase() === p.toLowerCase()); return near.length === 1 ? o[near[0]] : got;
}

/** One step of a run, as runTopic gives it. */
export type TraceStep = { id: string; name?: string | null; lines?: number[]; output?: any; added?: string[]; decision?: string; error?: string };
/** ruleId is null where no rule gave the answer: the name says why. failed: cases in which the rule ended with an error. lines: where its differences come from. */
export type RuleRow = { ruleId: string | null; name: string; kind: 'rule' | 'flow' | null; cases: number; checks: number; pass: number; failed: number; lines: { line: number; differences: number }[] };
/** In how many cases a reason was given by both, by the old system only, or by the product only. */
export type ReasonRow = { code: string; both: number; onlyOld: number; onlyNew: number; rule: string | null };
/** What an imported strategy met and did not know (see strategy-runtime.ts). */
export type SkippedRow = { what: string; cases: number; times: number };
/** A rule of the product, for the answers no case tells the rule of. makes: the words it works out. */
export type RuleFact = { id: string; name: string; type: string; definition: any; makes: string[] };
export type Checked = { field: string; ok: boolean; got: any; want: any };

// what a step answers beside its words: a product reads these as reasons and decision (REASON_KEYS in topic-run.ts)
const BESIDE = new Set(['reasons', 'reason', 'reasonText', 'outcome', 'decisionResult', 'clear', 'setDecision', '_errors', '_trace', '_unknown', '_match', '_state', '_skipped']);
/** The words a step set, as a run takes them: the lines that matched, and the lines of a calculation. */
function given(o: any): Record<string, any> {
  if (!o || typeof o !== 'object') return {};
  if (Array.isArray(o)) return Object.assign({}, ...o.filter(x => x?._match !== false).map(given));
  const out: Record<string, any> = {}; for (const [k, v] of Object.entries(o)) if (k === 'lines') Object.assign(out, given(v)); else if (!BESIDE.has(k)) out[k] = v; return out;
}
/** The step that gave a word its last value. A step that only gives the same value once more does not count, nor one that leaves it empty. */
export function stepOf(trace: TraceStep[], field: string): TraceStep | null {
  let last: TraceStep | null = null, was: string | undefined;
  for (const s of trace) { const v = getPath(given(s.output), field); if (v === undefined || (v === null && was === undefined)) continue; const now = JSON.stringify(v); if (now !== was) { last = s; was = now; } }
  return last;
}
const low = (s: any) => String(s ?? '').trim().toLowerCase();
/** Whose answer it is when the steps of the run were not kept, and when a limit of the product changed it after the last step. */
export const UNKNOWN = '?', LIMITS = 'limits';
type Words = { result?: string | null; decision?: string | null; reasons?: string | null; reasonText?: string | null };
/** The id of the rule or flow that gave one result of a run, '' when no step did. A list of reasons counts for the rule of the first of them.
 *  A step that was skipped, on a day it is not valid, gave nothing. names: the words that receive the decision and the reasons. */
export function giver(trace: (TraceStep & { skipped?: any })[] | null | undefined, field: string, out: any, names: Words = {}): string {
  if (!trace) return UNKNOWN; const ran = trace.filter(s => !s.skipped), last = (ok: (s: TraceStep) => boolean) => [...ran].reverse().find(ok)?.id;
  const is = (...xs: (string | null | undefined)[]) => xs.some(x => !!x && low(x) === low(field)); const top = out?.reason ? String(out.reason) : '';
  const raised = top ? last(s => !!s.added?.includes(top)) : undefined, decided = last(s => !!s.decision);
  if (decided === LIMITS && is('reason', 'reasonText', 'outcome', 'decisionResult', names.decision, names.result, names.reasonText)) return LIMITS;
  if (is('reasons', 'reason', 'reasonText', names.reasons, names.reasonText)) return raised ?? '';
  // a step that sets the word of the result itself keeps it
  const set = is('outcome', 'decisionResult', names.decision) ? undefined : stepOf(ran, field)?.id;
  return set ?? (is('outcome', 'decisionResult', names.decision, names.result) ? decided ?? raised ?? '' : '');
}
const NO_REASON = 'No reason raised', NO_RULE = 'No rule gives it';

/** Counts the compared cases by rule and by reason. names: the words that receive the decision and the reasons (topicSettings().outputs);
 *  approves: the outcome without a reason. */
export function tally(names: { result?: string | null; decision?: string | null; reasons?: string | null; reasonText?: string | null } = {}, approves = 'Approve') {
  type Check = { at: number; field: string; ok: boolean; step: TraceStep | null; code?: string; none: string };
  const checks: Check[] = [], raisedBy = new Map<string, TraceStep>(), failed = new Map<string, { name: string; cases: number }>(), skipped = new Map<string, SkippedRow>();
  const seen: { want: string[] | null; list: boolean; plain: boolean; all: string[]; top: string[] }[] = [];
  const is = (f: string, ...xs: (string | null | undefined)[]) => xs.some(x => !!x && low(x) === low(f));
  const ofTop = (f: string) => is(f, 'outcome', 'decisionResult', 'reasonText', names.decision, names.result, names.reasonText);
  const ofCodes = (c: Checked) => is(c.field, 'reasons', 'reason', names.reasons) || (!ofTop(c.field) && /reason|code/i.test(c.field) && codeSet(c.want).size > 0);
  // what a step gave is not kept: two thousand cases of an imported strategy would fill the memory
  const slim = (s: TraceStep | null): TraceStep | null => s && { id: s.id, name: s.name, lines: s.lines };
  const minus = (a: string[], b: string[]) => a.filter(x => !b.includes(x));

  function add(trace: TraceStep[], out: any, expected: Record<string, any>, results: Checked[]) {
    const at = seen.length, here = new Set<string>();
    for (const s of trace) {
      for (const c of s.added || []) if (!raisedBy.has(c)) raisedBy.set(c, { id: s.id, name: s.name });
      if (s.error) failed.set(s.id, { name: String(s.name || s.id), cases: (failed.get(s.id)?.cases || 0) + 1 });
      const left = own(s.output, '_skipped'); if (!left || typeof left !== 'object') continue;
      for (const [what, n] of Object.entries(left)) { const x = skipped.get(what) || { what, cases: 0, times: 0 }; skipped.set(what, x); x.times += Number(n) || 0; if (!here.has(what)) { here.add(what); x.cases++; } }
    }
    const raiser = (c: string) => trace.find(s => s.added?.includes(c)) || null;
    const coded = results.filter(ofCodes), main = coded.find(r => !is(r.field, 'reason')) || coded[0];
    const said = Object.entries(expected).find(([k]) => is(k, 'outcome', names.decision))?.[1];
    seen.push({ want: main ? codesIn(main.want) : null, list: !!main && !is(main.field, 'reason'), plain: !!said && low(said) === low(approves), all: codesIn(main && !is(main.field, 'reason') ? main.got : out?.reasons), top: codesIn(out?.reason) });
    const lost = main ? minus(codesIn(main.want), codesIn(main.got)) : [], extra = main ? minus(codesIn(main.got), codesIn(main.want)) : [];
    const decided = trace.filter(s => s.decision).pop() || null, top = typeof out?.reason === 'string' ? out.reason : '';
    for (const r of results) {
      const put = (step: TraceStep | null, code?: string, none = NO_RULE) => { checks.push({ at, field: r.field, ok: r.ok, step: slim(step), code, none }); };
      if (coded.includes(r)) {
        const want = codesIn(r.want), got = codesIn(r.got), all = r.ok ? got : [...minus(got, want), ...minus(want, got)];
        const known = all.filter(c => !r.ok || raiser(c));
        if (known.length) for (const c of known) put(raiser(c), c); else put(stepOf(trace, r.field), undefined, got.length ? NO_RULE : NO_REASON);
      } else if (ofTop(r.field)) {
        // the old system gave a reason that did not come, and what came is not wrong: the rule of that reason is what differs
        if (!r.ok && !decided && lost.length && !extra.includes(top)) put(null, lost[0], NO_REASON);
        else put(decided || (top && raiser(top)) || stepOf(trace, r.field), top && !decided ? top : undefined, NO_REASON);
      } else put(stepOf(trace, r.field));
    }
  }

  function done(rules: RuleFact[] = []) {
    const fact = new Map(rules.map(r => [r.id, r]));
    const texts = new Map<string, string>(); const textOf = (r: RuleFact) => { let t = texts.get(r.id); if (t === undefined) texts.set(r.id, t = JSON.stringify(r.definition ?? null)); return t; };
    // the steps of an imported strategy all hold the whole strategy: their text does not tell which one raises a code
    const raises = (code: string) => { const re = new RegExp(`(?<![\\w-])${code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`); return rules.filter(r => r.type !== 'SCRIPT' && re.test(textOf(r))); };
    const owners = new Map<string, { id: string; name: string } | null>();
    const ownerOf = (c: { step: TraceStep | null; code?: string; field: string }): { id: string; name: string } | null => {
      const s = c.step || (c.code ? raisedBy.get(c.code) : null); if (s) return { id: s.id, name: String(s.name || s.id) };
      const k = `${c.code ? 'c' : 'f'}|${c.code || low(c.field)}`; if (owners.has(k)) return owners.get(k)!;
      const xs = c.code ? raises(c.code) : rules.filter(r => r.makes.some(m => low(m) === low(c.field))); const o = xs.length === 1 ? { id: xs[0].id, name: xs[0].name } : null; owners.set(k, o); return o;
    };
    // the line that raises the reason; for a word the lines that matched, of which a table that stops at its first line used one
    const linesOf = (id: string, c: Check): number[] => {
      const d = fact.get(id)?.definition, i = c.code && Array.isArray(d?.rules) ? d.rules.findIndex((r: any) => Array.isArray(r?.reasons) && r.reasons.map(String).includes(c.code)) : -1;
      if (i >= 0) return [i + 1]; if (c.code || !c.step?.lines?.length) return [];
      return /^(FIRST|FIRST_MATCH|UNIQUE|ANY)$/i.test(String(d?.hitPolicy || 'FIRST')) ? c.step.lines.slice(0, 1) : c.step.lines;
    };
    const rows = new Map<string, RuleRow & { in: Set<number>; at: Map<number, number> }>(), counted = new Set<string>();
    const rowOf = (id: string | null, name: string) => { const k = id ?? `-${name}`; let r = rows.get(k); if (!r) rows.set(k, r = { ruleId: id, name, kind: id ? (fact.has(id) ? 'rule' : 'flow') : null, cases: 0, checks: 0, pass: 0, failed: 0, lines: [], in: new Set(), at: new Map() }); return r; };
    for (const c of checks) {
      const o = ownerOf(c), r = rowOf(o?.id ?? null, o?.name ?? c.none), k = `${c.at}|${c.field}|${o?.id ?? c.none}`;
      if (!c.ok && o) for (const n of linesOf(o.id, c)) r.at.set(n, (r.at.get(n) || 0) + 1);
      if (counted.has(k)) continue; counted.add(k); r.in.add(c.at); r.checks++; if (c.ok) r.pass++;
    }
    for (const [id, f] of failed) rowOf(id, f.name).failed = f.cases;
    const byRule: RuleRow[] = Array.from(rows.values()).map(({ in: cases, at, ...r }) => ({ ...r, cases: cases.size, lines: Array.from(at).map(([line, differences]) => ({ line, differences })).sort((a, b) => b.differences - a.differences || a.line - b.line) }))
      .sort((a, b) => (b.checks - b.pass) - (a.checks - a.pass) || b.failed - a.failed || b.checks - a.checks);
    // a case that names no reason is compared where the old system approved it: it gave none
    const list = seen.some(x => x.list), any = seen.some(x => x.want), by = new Map<string, ReasonRow>();
    for (const x of any ? seen : []) {
      const want = x.want || (x.plain ? [] : null); if (!want) continue; const got = list ? x.all : x.top;
      for (const code of new Set([...want, ...got])) { const r = by.get(code) || { code, both: 0, onlyOld: 0, onlyNew: 0, rule: ownerOf({ step: null, code, field: '' })?.name ?? null }; by.set(code, r); r[!got.includes(code) ? 'onlyOld' : !want.includes(code) ? 'onlyNew' : 'both']++; }
    }
    const byReason = Array.from(by.values()).sort((a, b) => (b.onlyOld + b.onlyNew) - (a.onlyOld + a.onlyNew) || a.code.localeCompare(b.code));
    return { byRule, byReason, skipped: Array.from(skipped.values()).sort((a, b) => b.cases - a.cases || a.what.localeCompare(b.what)) };
  }
  return { add, done };
}
