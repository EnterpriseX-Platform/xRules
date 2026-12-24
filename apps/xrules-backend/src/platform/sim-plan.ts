// A topic version as a plan the Rust engine runs for large-scale simulation (apps/xrules-engine/src/sim).
// Everything that needs the database or the project's words is worked out here once: rules as this version has them
// (settings filled for the product), the order they run in, the reason list, and every formula compiled to the
// same JavaScript text the API runs. The engine parses that text and runs it with JavaScript's meaning.
// What the engine does not do (flows, scorecards, lists with [], aggregates, value sets, per-item tables)
// is named in `why`, and the simulation then stays on the API's own path.
import type { ServedPlan } from './served.js';
import { prisma } from '../config/database.js';
import { compileExpr, compileExprWith, wordsSig, pathsOf } from '../services/expr.js';
import { CALC_FUNCS, plainTable } from '../services/execute.service.js';
import { hasDates, isDated, spanOf } from '../services/effective.js';
import { dateWords } from '../services/date-words.js';
import { DATE_FUNCS, isFormulaArg, usesGroupsOrReasons, whereParts } from '../services/table-eval.js';
import { RUN_WORDS, madeBy, topicSettings, prepareSteps } from './topic-run.js';
import { asApproved } from './product-live.js';
import { limitsStep } from './limit-words.js';
import type { Limit } from './limits-run.js';
import { dayIn, zoneOf } from './decision-day.js';

const CALC_NAMES = [...Object.keys(CALC_FUNCS), 'ASSIGN', '__blank'];
const FORMULA_FUNCS = [...Object.keys(DATE_FUNCS), '__of', '__agg', 'IF', 'MIN', 'MAX', 'ROUND', 'OR', 'AND', 'SUM'];
const num = (v: any) => (v === '' || v === null || v === undefined ? NaN : Number(String(v).replace(/,/g, '')));
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** table-eval's labelsToPaths: word names written as shown turned into their paths, outside quoted text */
function labelsToPaths(text: string, words: { term: string; path: string }[]): string {
  const ws = words.filter(w => w.term && w.path && w.term !== w.path).sort((a, b) => b.term.length - a.term.length);
  if (!ws.length) return text;
  return String(text).split(/("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/).map((part, i) => {
    if (i % 2) return part;
    let out = part;
    for (const w of ws) out = out.replace(new RegExp(`(?<![\\w.])${esc(w.term)}(?![\\w])`, 'gi'), `\u0003${w.path}\u0003`);
    return out.replace(/\u0003/g, '');
  }).join('');
}

/** A step with the first and the last day it runs, as days since 1970; null = no such day. */
const dated = (step: any, valid: [number | null, number | null] = [null, null]) => ({ kind: 'dated', name: step.name, valid, step });

export interface PlanResult { plan?: any; why?: string }

/** One version of a topic as an engine plan. day: the day every row is decided for. `sample` rows give the words a formula may name (with dots or spaces). limits: the ones the run was started with; else the ones in force. */
export async function buildPlan(t: any, overrides: Record<string, any>, sample: any[] = [], plan?: ServedPlan, day?: string | null, limits?: Limit[]): Promise<PlanResult> {
  if (plan?.product) t = asApproved(t, plan.product);                          // what callers get: the approved name, steps and settings
  const set = topicSettings(t);
  const product = t.product || null;
  const prep = await prepareSteps(t, product, overrides, 0, undefined, plan ?? null, limits);
  if (prep.flows.length) return { why: `the product runs ${prep.flows.length} flow${prep.flows.length === 1 ? '' : 's'}` };
  const project: any = (prep.base as any).project || { words: [], aggs: {}, sets: {} };
  const terms: { term: string; path: string }[] = project.words || [];
  const sets = new Set(Object.keys(project.sets || {}));
  const types: Record<string, string> = (prep.words as any).types || {};
  // every name a step can set, every word of the sample rows and the project's words: what formulas may name
  const names = new Set<string>(RUN_WORDS);
  for (const r of prep.rules) {
    const d: any = r.definition || {};
    for (const l of d.lines || []) if (l?.name) names.add(String(l.name).trim());
    for (const o of d.outputs || []) if (o?.name) names.add(String(o.name));
  }
  const samplePaths = new Set<string>(); for (const s of sample.slice(0, 50)) pathsOf(s).forEach(p => samplePaths.add(p));
  const calcPaths = [...prep.words, ...names, ...samplePaths];
  const ownPaths = [...samplePaths, ...names]; const cellPaths = [...terms.map(w => w.path), ...ownPaths];
  const steps: any[] = [];
  const byId = new Map(prep.rules.map((r: any) => [r.id, r]));
  for (const id of prep.order) {
    const r: any = byId.get(id); if (!r) continue;
    const d: any = r.definition || {};
    let span: ReturnType<typeof spanOf> = [null, null]; try { span = spanOf(d); } catch { steps.push({ kind: 'fails', name: r.name }); continue; }
    // a rule with days of its own runs on these only
    const add = (step: any) => steps.push(isDated(d) ? dated(step, span) : step);
    if (r.settingError) { add({ kind: 'fails', name: r.name }); continue; }
    if (r.type === 'FORMULA') {
      if (!Array.isArray(d.lines)) return { why: `${r.name} is a script formula` };
      const lines: any[] = [], made = new Set<string>();   // a word that a line works out is what that line gives, whatever its type
      for (const l of d.lines) {
        if (l?.table && typeof l.table === 'object') return { why: `${r.name} has table lines` };
        const name = String(l?.name || '').trim(); const expr = String(l?.expr || '').trim();
        if (!name && !expr) continue;
        if (!name) continue;
        if (!expr) { lines.push({ name, code: null }); continue; }
        const blankExpr = expr.replace(/\bISBLANK\(\s*(@?[A-Za-z_][\w.\- ]*?)\s*\)/g, (_m, w) => `__blank(${JSON.stringify(w)})`);
        let code: string | null = null;
        try { code = dateWords(compileExpr(blankExpr, calcPaths, CALC_NAMES), w => !made.has(w) && types[w] === 'date'); } catch { code = null; }
        made.add(name);
        if (code && /__(get|blank)\("@/.test(code)) return { why: `${r.name} uses a total over a list` };
        lines.push({ name, code });
      }
      add({ kind: 'calc', name: r.name, lines });
      continue;
    }
    if (r.type === 'DECISION_TABLE') {
      // a plain table answers as executeDmnLocally does for every row (the DMN executor only agrees with it on some
      // values, see engineAnswers): its own words only, no value sets
      const plain = !usesGroupsOrReasons(d); const def = plain ? plainTable(r) : d;
      if (plain && String(d?.hitPolicy).toUpperCase() === 'EVALUATE_ALL') return { why: `${r.name} evaluates every line (EVALUATE_ALL)` };
      if (d?.perItem?.list) return { why: `${r.name} runs per list item` };
      const cols: string[] = plain ? [] : (d.inputs || []).map((c: any) => String(c?.name || ''));
      const allNames: string[] = [...cols];
      for (const row of d.rules || []) { for (const m of row?.more || []) allNames.push(String(m?.name || '')); for (const g of row?.or || []) allNames.push(...Object.keys(g?.when || {})); }
      for (const n of allNames) {
        const p = n.replace(/^(any|all|count):/, '');
        if (/\[\]|^@/.test(p)) return { why: `${r.name} reads lists with [] or aggregates` };
        if (sets.has(p)) return { why: `${r.name} reads data with a list of values (${p})` };
        for (const part of p.split('+')) { const i = part.lastIndexOf('.'); if (i > 0 && sets.has(part.slice(0, i).trim())) return { why: `${r.name} reads a column of a list of values (${part})` }; }
      }
      const formulas: Record<string, string> = {}; const results: Record<string, { code: string; namesWord: boolean }> = {};
      const compileCell = (arg: string, labels = terms) => {
        const e = labelsToPaths(String(arg), labels);
        if (/\b([A-Za-z_]\w*) of ([A-Za-z_][\w.]*)/.test(e) || /@[A-Za-z_]/.test(e)) throw new Error('value-set columns and aggregates');
        const code = compileExprWith(e, wordsSig(cellPaths, FORMULA_FUNCS), cellPaths, FORMULA_FUNCS);
        return dateWords(code, w => !plain && project.types?.[w] === 'date', true);   // a plain table knows no types
      };
      const scan = (cell: any) => {
        if (typeof cell !== 'string') return;
        const s = cell.trim();
        if (/^\s*WHERE\b/i.test(s)) { const w = whereParts(s); w.conds.forEach(c => scan(c.cell)); if (w.count) scan(w.count); return; }
        const m = s.match(/^(>=|<=|!=|>|<|=|!IN|IN)\s*(.*)$/i); if (!m) return;
        const op = m[1].toUpperCase(); if (op === 'IN' || op === '!IN') return;
        if (isFormulaArg(m[2], op)) formulas[m[2]] = compileCell(m[2]);
      };
      try {
        for (const row of d.rules || []) {
          (row?.inputs || []).forEach(scan); (row?.more || []).forEach((m: any) => scan(m?.cell));
          for (const g of row?.or || []) Object.values(g?.when || {}).forEach(scan);
          for (const c of row?.outputs || []) {
            if (typeof c !== 'string') continue;
            const s = c.trim(); if (!s || !isNaN(num(s)) || /^"[^"]*"$|^'[^']*'$/.test(s)) continue;
            const withPaths = plain ? s : labelsToPaths(s, terms);
            const namesWord = (plain ? ownPaths : cellPaths).some(p => p && new RegExp(`(?<![\\w.])${esc(p)}(?![\\w])`).test(withPaths));
            const looksLikeFormula = /[*/+×÷()−^]|\s-\s|^[A-Z_]+\(|^if\b/i.test(s);
            if (!namesWord && !looksLikeFormula) continue;
            // a plain table gives the text back when the word is not in the row
            results[s] = { code: compileCell(s, plain ? [] : terms), namesWord: !plain && namesWord };
          }
        }
      } catch (e: any) { return { why: `${r.name} uses ${e?.message || e}` }; }
      // an engine that does not know dates on lines must refuse the table, not use every line of it
      add({ kind: hasDates(d.rules) ? 'table_dated' : 'table', name: r.name, def, formulas, results });
      continue;
    }
    return { why: `${r.name} is a ${String(r.type).toLowerCase().replace(/_/g, ' ')} rule` };
  }
  // an engine that does not know this way to find the day must refuse the plan: it passes over a key it does not know, never a kind of step
  if ((day || set.decisionDateField) && steps[0]?.kind !== 'dated') steps.splice(0, 1, dated(steps[0] ?? { kind: 'calc', name: 'Decision date', lines: [] }));
  const kept = limitsStep(prep.limits || [], { made: prep.made, outcomes: set.outcomes, words: calcPaths }); if (kept.why) return { why: kept.why }; if (kept.step) steps.push(kept.step);
  return { plan: {
    product, steps, types, today: dayIn(await zoneOf(t.projectId)).getTime(), ...(day && { day }),
    catalogue: Array.from(prep.base as any[]).map((x: any) => ({ code: x.code, text: x.text ?? null, outcome: x.outcome, result: x.result ?? null, priority: x.priority })),
    topic: { decisionDate: set.decisionDate, ...(set.decisionDateField && { decisionDateField: set.decisionDateField }), noReason: set.noReason, outcomes: set.outcomes, outputs: set.outputs },
  } };
}
/** The answers live traffic already got, as a version of a run: the limits are counted on them and change none of them. */
export async function recordedPlan(t: any, sample: any[], limits: Limit[]): Promise<PlanResult> {
  if (!limits.length) return { plan: { recorded: true, steps: [] } };
  const where = { topicId: t.id }, set = topicSettings(t);
  const [rules, flows] = await Promise.all([prisma.rule.findMany({ where, select: { definition: true } }), prisma.flow.findMany({ where, select: { outputSchema: true } })]);
  const words = [...new Set(sample.slice(0, 50).flatMap(({ __recorded, ...row }: any) => [...pathsOf(row), ...pathsOf(__recorded || {})]))];
  const { step, why } = limitsStep(limits, { made: madeBy(rules, flows), outcomes: set.outcomes, words }); if (why) return { why };
  return { plan: { recorded: true, steps: step ? [step] : [], today: dayIn(await zoneOf(t.projectId)).getTime(), topic: { decisionDate: set.decisionDate, ...(set.decisionDateField && { decisionDateField: set.decisionDateField }) } } };
}
