// What the Test tab works out from saved cases and runs: which value failed and what set it, the order of the list, the
// fields a product takes in, and what a run becomes when it is kept as a case.

export const strip = (p: any) => String(p ?? '').replace(/^\$\.?/, '');
/** A value by its path; a name that has a dot in it is found as it is written. */
export const readPath = (o: any, p: any): any => { const k = strip(p); if (o && typeof o === 'object' && k in o) return o[k]; return k.split('.').filter(Boolean).reduce((a, x) => a?.[x], o); };
export const leafPaths = (o: any, pre = ''): string[] => !o || typeof o !== 'object' || Array.isArray(o) ? (pre ? [pre] : []) : Object.entries(o).flatMap(([k, v]) => leafPaths(v, pre ? `${pre}.${k}` : k));
export const isBlank = (v: any) => v === null || v === undefined || v === '';

/** A value in a cell or a sentence. */
export const showValue = (v: any): string => isBlank(v) ? '—' : Array.isArray(v) ? (v.length ? v.map(x => (x && typeof x === 'object' ? JSON.stringify(x) : String(x))).join(' ') : '—')
  : typeof v === 'number' ? (Math.round(v * 1e6) / 1e6).toLocaleString('en-US', { maximumFractionDigits: 6 }) : typeof v === 'object' ? JSON.stringify(v) : String(v);

// ---- cases

export const isFailing = (c: any) => c?.lastStatus === 'FAIL' || c?.lastStatus === 'ERROR';
const rank = (c: any) => (isFailing(c) ? 0 : c?.lastStatus === 'PASS' ? 2 : 1);
/** Failing cases first, then those not run, then those that pass; inside each group the order they were in. */
export const failingFirst = <T,>(cases: T[]): T[] => cases.map((c, i) => ({ c, i })).sort((a, b) => rank(a.c) - rank(b.c) || a.i - b.i).map(x => x.c);

/** One check of the last run. `path` is empty for a check that is not about one value (a step that stopped, a finding). */
export type Checked = { path: string; expected?: any; got?: any; message: string; ruleId?: string };
/** The checks of a case's last run: those that failed, those that match, and notes (true, and about no value: nothing to fix). */
export function checksOf(c: any): { failed: Checked[]; matched: Checked[]; notes: Checked[] } {
  const r = c?.lastResult || {}; const exps: any[] = Array.isArray(c?.expectations) ? c.expectations : [];
  const failed: Checked[] = []; const matched: Checked[] = []; const notes: Checked[] = [];
  (r.checks || []).forEach((k: any, i: number) => {
    // a run that stopped has one message and no values: it must not be read as the first expected value
    const e = c.lastStatus === 'ERROR' ? null : exps[i];
    // a case of a recorded decision keeps which value it was, not what came out (server: decision-cases.ts, bareCheck)
    if ((r.recorded || c.inputHidden) && !k?.step && k?.message && !/ /.test(k.message)) { (k.ok ? matched : failed).push({ path: strip(k.message), expected: e?.value, message: '' }); return; }
    const x: Checked = e?.path && strip(e.path) ? { path: strip(e.path), expected: e.value, got: readPath(r.output, e.path), message: String(k?.message || '') } : { path: '', message: String(k?.message || ''), ...(k?.step && { ruleId: String(k.step) }) };
    (!k?.ok ? failed : !x.path && x.message ? notes : matched).push(x);
  });
  return { failed, matched, notes };
}

/** The next (or, back = true, the previous) failing case after this one, around the end; null when there is no other. */
export function nextFailing<T extends { id: string }>(cases: T[], from: string | null, back = false): T | null {
  const n = cases.length; const at = cases.findIndex(c => c.id === from);
  for (let k = 1; k <= n; k++) { const c = cases[(((back ? (at < 0 ? 0 : at) - k : at + k) % n) + n) % n]; if (c.id !== from && isFailing(c)) return c; }
  return null;
}

// ---- the steps of a run

const ANSWER = ['reasons', 'reason', 'reasonText', 'outcome', 'decisionResult'];
const NOT_VALUES = new Set([...ANSWER, 'clear', 'setDecision', 'lines', '_match']);
const values = (o: any): [string, any][] => !o || typeof o !== 'object' || Array.isArray(o) ? [] : Object.entries(o).filter(([k]) => !k.startsWith('_') && !NOT_VALUES.has(k));

/** Whether a step did anything in a run: lines matched, reasons given or taken back, the outcome set, a value worked out. */
export function stepActed(t: any): boolean {
  if (!t || t.error) return false;
  if (t.added?.length || t.cleared?.length || t.decision !== undefined) return true;
  if (t.lines) return t.lines.length > 0;
  const o = t.output;
  return !!o && typeof o === 'object' && Object.values(o).some(v => !isBlank(v) && !(Array.isArray(v) && !v.length));
}
/** Whether a rule did anything for a case in its last run. */
export const appliedIn = (c: any, ruleId: string): boolean => stepActed((c?.lastResult?.output?._trace || []).find((x: any) => x?.id === ruleId));

export type StepError = { ruleId: string; name: string; line?: number; error: string; detail?: string };
/** Steps and lines that stopped in a run; a line that only waits for a broken one is left out. */
export function stepErrors(trace: any[] | undefined): StepError[] {
  const out: StepError[] = [];
  for (const t of trace || []) {
    if (!t?.id) continue;
    if (t.lineErrors) for (const e of Object.values(t.lineErrors) as any[]) { if (!e?.dependsOn) out.push({ ruleId: t.id, name: t.name, line: e?.line, error: String(e?.error || ''), detail: e?.detail }); }
    else if (t.error) out.push({ ruleId: t.id, name: t.name, error: String(t.error) });
  }
  return out;
}
/** Lines that stopped in the last run, across all cases: one broken line fails every case, so the count of failing cases
 *  says nothing; these are what to fix. */
export function brokenLines(cases: any[]): StepError[] {
  const out = new Map<string, StepError>();
  for (const c of cases) for (const e of stepErrors(c?.lastResult?.output?._trace)) { const k = `${e.ruleId}:${e.line ?? ''}`; if (!out.has(k)) out.set(k, e); }
  return Array.from(out.values());
}

/** The steps that gave a value: the last one that set it, or for the outcome and reasons every step that raised, cleared or decided. */
export function setBy(trace: any[] | undefined, path: string): any[] {
  const p = strip(path); const all = (trace || []).filter(t => t && !t.error);
  if (!ANSWER.includes(p)) {
    const last = all.filter(t => values(t.output).length && readPath(t.output, p) !== undefined).pop();
    if (last) return [last];
  }
  // a word the product sends the outcome or the reasons to is set by no step: the steps behind the outcome answer for it
  const said = all.filter(t => t.added?.length || t.cleared?.length || t.decision !== undefined);
  const decided = said.filter(t => t.decision !== undefined);
  return p === 'outcome' && decided.length ? [decided[decided.length - 1]] : said;
}

/** The lines of a step that set a value, for a link: a table says which lines applied, a calculation has one line for each value. */
export function linesFor(t: any, path: string, decisions?: any[]): number[] {
  if (t?.lines?.length) return t.lines;
  const i = (decisions?.find(d => d.id === t?.id)?.definition?.lines || []).findIndex((l: any) => l?.name === strip(path));
  return i >= 0 ? [i + 1] : [];
}
/** The steps that gave a reason. */
export const gaveReason = (trace: any[] | undefined, code: string): any[] => (trace || []).filter(t => t?.added?.map(String).includes(String(code)));

/** What a step worked out, the values asked about first. */
export function stepValues(t: any, first: string[] = []): [string, any][] {
  const xs = values(t?.output).filter(([, v]) => !isBlank(v)); const on = new Set(first.map(p => strip(p).split('.')[0]));
  return [...xs.filter(([k]) => first.includes(k) || on.has(k)), ...xs.filter(([k]) => !first.includes(k) && !on.has(k))];
}

/** The values of an answer, the outcome and reasons first, helpers left out. */
export function answerRows(o: any): [string, any][] {
  if (!o || typeof o !== 'object') return isBlank(o) ? [] : [['result', o]];
  const xs = Object.entries(o).filter(([k]) => !k.startsWith('_'));
  const top = ['outcome', 'decisionResult', 'reasons', 'reasonText'];
  return [...top.filter(k => k in o).map(k => [k, o[k]] as [string, any]), ...xs.filter(([k]) => !ANSWER.includes(k)), ...xs.filter(([k]) => k === 'reason')];
}

// ---- trying an input, and keeping it as a case

/**
 * What a case kept from an answer expects. Only values the server finds again on the next run: it reads "a.b" as b inside a,
 * so a name written with a dot is left out (`left`) and does not make the case fail for ever.
 */
export function expectedFrom(output: any): { expected: Record<string, any>; left: string[] } {
  const expected: Record<string, any> = {}; const left: string[] = [];
  for (const [k, v] of Object.entries(output && typeof output === 'object' && !Array.isArray(output) ? output : {}) as [string, any][]) {
    if (k.startsWith('_') || isBlank(v)) continue;
    const found = k.split('.').filter(Boolean).reduce((a: any, x) => a?.[x], output);
    if (JSON.stringify(found) === JSON.stringify(v)) expected[k] = v; else left.push(k);
  }
  return { expected, left };
}

export type FieldLike = { name: string; type?: string };
// words the run itself gives (what earlier steps raised), and "any payment where …" of a list: neither is typed as one value
const NOT_TYPED = /^(reasons|outcomes|top reason|top outcome) so far$|^(any|all):|^@|\[/;
/** What a whole product takes in: the inputs of all its rules that no rule works out, the data its calculations read, and
 *  whatever its cases already send. */
export function productFields(rules: { inputs: FieldLike[]; outputs: string[] }[], reads: string[], cases: { input: any }[]): FieldLike[] {
  const made = new Set(rules.flatMap(r => r.outputs).filter(Boolean)); const out = new Map<string, FieldLike>();
  const add = (f: FieldLike) => { const had = out.get(f.name); if (!f.name || NOT_TYPED.test(f.name)) return; if (!had) out.set(f.name, f); else if (!had.type && f.type) out.set(f.name, { ...had, type: f.type }); };
  rules.forEach(r => r.inputs.forEach(f => { if (!made.has(f.name)) add(f); }));
  reads.forEach(name => { if (!made.has(name)) add({ name }); });
  cases.forEach(c => leafPaths(c.input).forEach(name => add({ name })));
  return Array.from(out.values());
}
/** The words a rule works out. */
export const madeBy = (d: any): string[] => [...(d?.definition?.outputs || []), ...(d?.type === 'FORMULA' ? d?.definition?.lines || [] : [])].map((o: any) => o?.name).filter(Boolean);

// ---- before and after

type Side = { outcome: any; line: any; reasons?: string };
/** One side of a changed case on one line: the outcome and the credit line, with the reasons when only they differ. */
export function sideText(x: Side, other: Side): string {
  const same = x.outcome === other.outcome && x.line === other.line;
  return [showValue(x.outcome), typeof x.line === 'number' ? Math.round(x.line).toLocaleString('en-US') : '', same ? String(x.reasons || '').split(':').filter(Boolean).join(' ') || 'no reason' : ''].filter(Boolean).join(' · ');
}
/** What one step did differently, as short phrases. */
export function whyParts(w: any, label: (p: string) => string = p => p): string[] {
  const list = (verb: string, xs?: string[]) => (xs?.length ? [`${verb} ${xs.join(', ')}`] : []);
  return [...list('raises', w.raised), ...list('no longer raises', w.noLongerRaised), ...list('clears', w.cleared), ...list('no longer clears', w.noLongerCleared),
    ...(w.words || []).map((x: any) => `${label(x.word)} ${showValue(x.before)} to ${showValue(x.after)}`), ...(w.error ? [`error ${w.error}`] : [])];
}
/** Changed cases first, the rest folded away; nothing is folded when nothing changed or nothing is compared. */
export const changedFirst = <T extends { changed?: boolean }>(rows: T[]): { changed: T[]; same: T[] } => ({ changed: rows.filter(r => r.changed), same: rows.filter(r => !r.changed) });

/** A short mark of what a result was worked out from: when it is another one, the result is old and is not shown. */
export function stampOf(x: any): string { const s = JSON.stringify(x) || ''; let h = 5381; for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0; return h.toString(36); }
