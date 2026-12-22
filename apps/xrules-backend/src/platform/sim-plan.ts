// A topic version as a plan the Rust engine runs for large-scale simulation (apps/xrules-engine/src/sim).
// Everything that needs the database or the project's words is worked out here once: rules as this version has them
// (settings filled for the product), the order they run in, the reason list, and every formula compiled to the
// same JavaScript text the API runs. The engine parses that text and runs it with JavaScript's meaning.
// What the engine does not do (flows, scorecards, lists with [], aggregates, value sets, per-item tables, tables
// that go to the DMN engine) is named in `why`, and the simulation then stays on the API's own path.
import type { ServedPlan } from './served.js';
import { compileExpr, compileExprWith, wordsSig, pathsOf } from '../services/expr.js';
import { CALC_FUNCS, transformDefinitionForEngine, engineHitPolicy } from '../services/execute.service.js';
import { DATE_FUNCS, isFormulaArg, usesGroupsOrReasons, whereParts } from '../services/table-eval.js';
import { RUN_WORDS, topicSettings, prepareSteps } from './topic-run.js';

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

export interface PlanResult { plan?: any; why?: string }

/** One version of a topic as an engine plan. `sample` rows give the words a formula may name (with dots or spaces). */
export async function buildPlan(t: any, overrides: Record<string, any>, sample: any[] = [], plan?: ServedPlan): Promise<PlanResult> {
  const set = topicSettings(t);
  const product = t.product || null;
  const prep = await prepareSteps(t, product, overrides, 0, undefined, plan ?? null);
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
  const cellPaths = [...terms.map(w => w.path), ...samplePaths, ...names];
  const steps: any[] = [];
  const byId = new Map(prep.rules.map((r: any) => [r.id, r]));
  for (const id of prep.order) {
    const r: any = byId.get(id); if (!r) continue;
    const d: any = r.definition || {};
    if (r.settingError) { steps.push({ kind: 'fails', name: r.name }); continue; }
    if (r.type === 'FORMULA') {
      if (!Array.isArray(d.lines)) return { why: `${r.name} is a script formula` };
      const lines: any[] = [];
      for (const l of d.lines) {
        if (l?.table && typeof l.table === 'object') return { why: `${r.name} has table lines` };
        const name = String(l?.name || '').trim(); const expr = String(l?.expr || '').trim();
        if (!name && !expr) continue;
        if (!name) continue;
        if (!expr) { lines.push({ name, code: null }); continue; }
        const blankExpr = expr.replace(/\bISBLANK\(\s*([A-Za-z_][\w.\- ]*?)\s*\)/g, (_m, w) => `__blank(${JSON.stringify(w)})`);
        let code: string | null = null;
        try { code = compileExpr(blankExpr, calcPaths, CALC_NAMES); } catch { code = null; }
        lines.push({ name, code });
      }
      steps.push({ kind: 'calc', name: r.name, lines });
      continue;
    }
    if (r.type === 'DECISION_TABLE' && !usesGroupsOrReasons(d)) {
      // a plain table goes to the engine's DMN executor in the API too: the same executor, the same Else row and shaping
      if (String(d?.hitPolicy).toUpperCase() === 'EVALUATE_ALL') return { why: `${r.name} evaluates every line (EVALUATE_ALL)` };
      const isElse = (c: any) => typeof c === 'string' && ['else', '_else_'].includes(c.trim().toLowerCase());
      const elseRow = (d.rules || []).find((x: any) => Array.isArray(x?.inputs) && x.inputs.length > 0 && x.inputs.some(isElse));
      steps.push({ kind: 'dmn', name: r.name, engineDef: transformDefinitionForEngine(r), dmnPolicy: engineHitPolicy(d?.hitPolicy), hitPolicy: d?.hitPolicy ?? null,
        elseRow: elseRow ? (d.outputs || []).map((o: any, i: number) => ({ name: o.name, value: elseRow.outputs?.[i] ?? null })) : null });
      continue;
    }
    if (r.type === 'DECISION_TABLE') {
      if (d?.perItem?.list) return { why: `${r.name} runs per list item` };
      const cols: string[] = (d.inputs || []).map((c: any) => String(c?.name || ''));
      const allNames: string[] = [...cols];
      for (const row of d.rules || []) { for (const m of row?.more || []) allNames.push(String(m?.name || '')); for (const g of row?.or || []) allNames.push(...Object.keys(g?.when || {})); }
      for (const n of allNames) {
        const p = n.replace(/^(any|all|count):/, '');
        if (/\[\]|^@/.test(p)) return { why: `${r.name} reads lists with [] or aggregates` };
        if (sets.has(p)) return { why: `${r.name} reads a value-set word (${p})` };
        for (const part of p.split('+')) { const i = part.lastIndexOf('.'); if (i > 0 && sets.has(part.slice(0, i).trim())) return { why: `${r.name} reads a value-set column (${part})` }; }
      }
      const formulas: Record<string, string> = {}; const results: Record<string, { code: string; namesWord: boolean }> = {};
      const compileCell = (arg: string) => {
        const e = labelsToPaths(String(arg), terms);
        if (/\b([A-Za-z_]\w*) of ([A-Za-z_][\w.]*)/.test(e) || /@[A-Za-z_]/.test(e)) throw new Error('value-set columns and aggregates');
        return compileExprWith(e, wordsSig(cellPaths, FORMULA_FUNCS), cellPaths, FORMULA_FUNCS);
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
            const withPaths = labelsToPaths(s, terms);
            const namesWord = cellPaths.some(p => p && new RegExp(`(?<![\\w.])${esc(p)}(?![\\w])`).test(withPaths));
            const looksLikeFormula = /[*/+×÷()−]|\s-\s|^[A-Z_]+\(|^if\b/i.test(s);
            if (!namesWord && !looksLikeFormula) continue;
            results[s] = { code: compileCell(s), namesWord };
          }
        }
      } catch (e: any) { return { why: `${r.name} uses ${e?.message || e}` }; }
      steps.push({ kind: 'table', name: r.name, def: d, formulas, results });
      continue;
    }
    return { why: `${r.name} is a ${String(r.type).toLowerCase().replace(/_/g, ' ')} rule` };
  }
  const n = new Date();
  return { plan: {
    product, steps, types, today: Date.UTC(n.getFullYear(), n.getMonth(), n.getDate()),
    catalogue: Array.from(prep.base as any[]).map((x: any) => ({ code: x.code, text: x.text ?? null, outcome: x.outcome, result: x.result ?? null, priority: x.priority })),
    topic: { decisionDate: set.decisionDate, noReason: set.noReason, outcomes: set.outcomes, outputs: set.outputs },
  } };
}
