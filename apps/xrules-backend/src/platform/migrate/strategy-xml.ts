// Importer for strategy design exports: an XML file whose root is <client_system> with a <data_universe> (data
// dictionary of characteristics) and component libraries holding process flows, subroutine flows, strategy tables,
// derived data, user script functions, sub-populations, class sets, policy rules / rule sets, scorecards, trees and
// action setters. See docs/migration-importers.md for the format assumptions.
//
// What it makes: one topic with a step per call (or one step when the strategy has no call split), each step a Script
// rule that runs the imported strategy with the embedded runtime (strategy-runtime.ts); every strategy table and class
// set also becomes a decision table, every sub-population and policy rule a readable rule line, so people can read and
// later rebuild the logic natively. The mapping report lists every source element, its target and what was skipped.
import { parseXml, kids, kid, txt, all, esc, type XNode } from './xml.js';
import { createStrategyRuntime } from './strategy-runtime.js';
import { checkModel } from './strategy-check.js';
import type { Importer, ImportPlan, MapRow } from './types.js';

const nameOf = (e: XNode) => e.attrs.name || kid(e, 'obj_info')?.attrs.name || '';
const scriptOf = (e: XNode) => txt(kid(e, 'script'));

function fpOf(e: XNode | undefined) {
  if (!e) return null;
  const a = e.attrs; const map: Record<string, string> = {};
  for (const m of kids(e, 'mapping_entry')) map[txt(kid(m, 'key'))] = txt(kid(m, 'value'));
  const vals: [string, string][] = all(e, 'valuepair').map(v => [txt(kid(v, 'key')), txt(kid(v, 'valueString'))]);
  const fp: any = { type: a.type };
  if (a.func_obj) fp.obj = a.func_obj;
  if (a.stategyTable_entry || a.strategyTable_entry) fp.entry = a.stategyTable_entry || a.strategyTable_entry;
  if (Object.keys(map).length) fp.map = map;
  if (vals.length) fp.vals = vals;
  if (a.decision_category) fp.cat = a.decision_category;
  if (a.reason_code) fp.code = a.reason_code;
  if (a.merge_table1) { fp.t1 = a.merge_table1; fp.t2 = a.merge_table2; }
  return fp;
}
function poOf(e: XNode): any {
  const po: any = { t: e.attrs.type || 'process' };
  if (e.attrs.name) po.n = e.attrs.name;
  if (e.attrs.subroutineflow) po.sub = e.attrs.subroutineflow;
  const fp = fpOf(kid(e, 'functional_process')); if (fp) po.fp = fp;
  const ks = kids(e, 'process_object').map(poOf); if (ks.length) po.kids = ks;
  const br = kids(e, 'xconnector').map(x => ({ o: kid(x, 'outcome')?.attrs.name || '', po: kids(x, 'process_object').map(poOf) }));
  if (br.length) po.br = br;
  return po;
}
// the outcome_flow under a process flow is the editor's template for new leaves; the real tree is the direct process objects
const flowOf = (pf: XNode) => ({ type: pf.attrs.type, body: kids(pf, 'process_object').map(poOf) });

/** Parameters of a user function: unqualified names (no '.') the script reads, in order of first use. */
function paramsOf(script: string, count: number) {
  if (!count) return [];
  const out: string[] = [];
  for (const m of script.replace(/\/\/[^\n]*/g, '').matchAll(/'([^'.\n]+)'/g)) { const n = m[1].trim(); if (!out.includes(n) && !/^\$/.test(n)) out.push(n); }
  return out.slice(0, count);
}

export function buildModel(xml: string) {
  const root = parseXml(xml);
  const cs = kid(root, 'client_system'); if (!cs) throw new Error('Not a strategy design export (no <client_system>)');
  const chars: Record<string, { type: number; array: number }> = {};
  for (const ds of all(cs, 'data_source')) for (const c of kids(ds, 'characteristic')) {
    const src = ds.attrs.name ? `${ds.attrs.name}.` : '';
    const nm = c.attrs.name; if (!nm) continue;
    chars[nm.startsWith(src) ? nm : src + nm] = { type: Number(txt(kid(c, 'data_type')) || 2), array: Number(txt(kid(c, 'array_size')) || 0) };
  }
  const model: any = { chars, functions: {}, derived: {}, subpops: {}, classsets: [], tables: {}, policyRules: {}, ruleSets: {}, scorecards: {}, flows: {}, subroutines: {}, trees: {}, actionSetters: {}, entry: null, callPath: null };
  const report: MapRow[] = [];
  for (const f of all(cs, 'user_script_func')) {
    const s = scriptOf(f); const n = nameOf(f); const count = kids(f, 'func_param').length;
    model.functions[n] = { params: paramsOf(s, count), count, script: s };
  }
  for (const d of all(cs, 'derived_data')) model.derived[nameOf(d)] = scriptOf(d);
  for (const s of all(cs, 'sub_pop')) model.subpops[nameOf(s)] = scriptOf(s);
  for (const c of all(cs, 'class_set')) {
    const base = kid(c, 'base_class_set');
    model.classsets.push({ name: nameOf(c), char: c.attrs.linked_characteristic_name || '', type: Number(c.attrs.data_type || 2),
      intervals: kids(base, 'interval').map(iv => ({ name: iv.attrs.name, outcome: kid(iv, 'outcome')?.attrs.name || iv.attrs.name, ranges: kids(iv, 'range').map(txt), others: txt(kid(iv, 'is_Others')) === 'true' })) });
  }
  for (const st of all(cs, 'strategy_table')) {
    const rows: Record<string, Record<string, string>> = {}; const controls = new Set<string>();
    for (const tb of kids(st, 'table')) for (const row of kids(tb, 'row')) {
      const cells: Record<string, string> = {};
      for (const col of kids(row, 'col')) { const k = col.attrs.name; if (!k || /^Container/.test(k)) continue; controls.add(k); const v = txt(col); if (v !== '') cells[k] = v; }
      rows[row.attrs.name || `row ${row.attrs.num}`] = cells;
    }
    const exec = txt(kid(kid(st, 'execution_script'), 'script'));
    model.tables[nameOf(st)] = { rows, controls: Array.from(controls), exec };
  }
  for (const pr of all(cs, 'policy_rule')) model.policyRules[nameOf(pr)] = { script: txt(kid(pr, 'policy_rule_script')), code: txt(kid(pr, 'policy_rule_reason_code_name')) || null, mode: txt(kid(pr, 'evaluation_mode')) !== 'false' };
  for (const rs of all(cs, 'policy_rule_set')) {
    const seq = kid(rs, 'category_sequence'); const next: Record<string, { t: string | null; f: string | null }> = {};
    for (const el of kids(seq, 'category_sequence_element')) next[txt(kid(el, 'decision_category_name'))] = { t: txt(kid(el, 'next_true_element_name')) || null, f: txt(kid(el, 'next_false_element_name')) || null };
    const map = [...kids(kid(rs, 'decision_category_to_policy_rule_map'), 'map_element'), ...kids(kid(rs, 'decision_category_to_optional_policy_rule_map'), 'map_element')]
      .map(m => ({ category: txt(kid(m, 'mapped_decision_category_name')), rule: txt(kid(m, 'mapped_policy_rule_name')), priority: Number(txt(kid(m, 'mapped_element_priority')) || 0) }));
    model.ruleSets[nameOf(rs)] = { sequence: { first: txt(kid(seq, 'first_element_name')) || null, next }, map };
  }
  for (const sc of all(cs, 'score_card')) model.scorecards[nameOf(sc)] = { elements: kids(sc, 'scoring_elements').map(el => ({ kind: el.attrs.element_type, name: el.attrs.name, default: Number(txt(kid(el, 'defaultExpectedScore')) || 0),
    rules: kids(el, 'scoring_rule').map(r => ({ weight: txt(kid(r, 'scoreWeight')), outcome: kid(r, 'outcome')?.attrs.name || '' })) })) };
  // process flows: library flows, flows inside subroutine flows, trees and action setters
  const inside = new Set<XNode>();
  for (const t of all(cs, 'tree')) { const pf = all(t, 'process_flow')[0]; if (pf) { model.trees[nameOf(t)] = flowOf(pf); all(t, 'process_flow').forEach(x => inside.add(x)); } }
  for (const a of all(cs, 'action_setter')) { const pf = all(a, 'process_flow')[0]; if (pf) { model.actionSetters[nameOf(a)] = flowOf(pf); all(a, 'process_flow').forEach(x => inside.add(x)); } }
  for (const s of all(cs, 'subroutine_flow')) model.subroutines[nameOf(s)] = all(s, 'flow_ref').map(f => f.attrs.name);
  for (const pf of all(cs, 'process_flow')) if (!inside.has(pf) && pf.attrs.name && !model.flows[pf.attrs.name]) model.flows[pf.attrs.name] = flowOf(pf);
  const bo = all(cs, 'business_objective_flow')[0];
  const first = bo ? all(bo, 'process_flow')[0] : null;
  model.entry = first?.attrs.name || Object.keys(model.flows)[0] || null;
  // the call split: a class-set split on the entry flow's first level
  const entryFlow = model.entry ? model.flows[model.entry] : null;
  const callSplit = entryFlow?.body?.find((p: any) => p.t === 'classsetsplit');
  if (callSplit) { const c = model.classsets.find((x: any) => String(callSplit.fp?.obj || '').endsWith(`.${x.name}`)); if (c) model.callPath = c.char; model.calls = (c?.intervals || []).filter((i: any) => !i.others).map((i: any) => ({ name: i.outcome, value: Number(String(i.ranges?.[0] ?? '').replace(/"/g, '')) || String(i.ranges?.[0] ?? '').replace(/"/g, '') })); }

  // ---- report rows: every component and what it became. Mapped means that all of it runs; what does not is said beside it
  const row = (source: string, kind: string, target: string, status: MapRow['status'], note = '') => report.push({ source, kind, target, status, note });
  const { gapsOf, missing } = checkModel(model);
  const part = (source: string, kind: string, target: string, note = '') => { const g = gapsOf(kind, source); row(source, kind, target, g.length ? 'partial' : 'mapped', [...g, ...(note ? [note] : [])].join('; ')); };
  for (const [n, c] of Object.entries<any>(chars)) row(n, 'characteristic', 'data path read and written by the step scripts', 'mapped', c.type === 1 ? 'number' : 'text');
  for (const n of Object.keys(model.functions)) part(n, 'user function', 'function inside the step scripts', `${model.functions[n].params.length} parameter(s)`);
  for (const n of Object.keys(model.derived)) part(n, 'derived data', 'statements inside the step scripts');
  for (const n of Object.keys(model.subpops)) part(n, 'sub-population', 'condition inside the step scripts');
  for (const c of model.classsets) part(c.name, 'class set', `decision table "${c.name}"`, `${c.intervals.length} bands on ${c.char}`);
  for (const [n, t] of Object.entries<any>(model.tables)) part(n, 'strategy table', `decision table "${n}"`, `${Object.keys(t.rows).length} rows`);
  for (const [n, p] of Object.entries<any>(model.policyRules)) part(n, 'policy rule', `reason ${p.code || n}`);
  for (const n of Object.keys(model.ruleSets)) part(n, 'policy rule set', 'reason list inside the step scripts');
  for (const n of Object.keys(model.scorecards)) part(n, 'scorecard', 'score inside the step scripts');
  for (const n of Object.keys(model.flows)) part(n, 'process flow', 'flow inside the step scripts');
  for (const n of Object.keys(model.subroutines)) part(n, 'subroutine flow', 'flow order inside the step scripts');
  for (const n of Object.keys(model.trees)) part(n, 'tree', 'tree inside the step scripts');
  for (const n of Object.keys(model.actionSetters)) part(n, 'action setter', 'value setting inside the step scripts');
  // named by the strategy, and not in the file
  for (const m of missing) row(m.name, m.kind, '-', 'unmapped', `not in the file, used by ${m.by.slice(0, 3).join(', ')}${m.by.length > 3 ? ` and ${m.by.length - 3} more` : ''}`);
  // parts of the file the runtime does not read
  const KNOWN = new Set(['user_script_func', 'derived_data', 'sub_pop', 'class_set', 'strategy_table', 'policy_rule', 'policy_rule_set', 'score_card', 'process_flow', 'subroutine_flow', 'tree', 'action_setter', 'business_objective', 'obj_info', 'reason_code', 'default_category_sequence']);
  const other = new Map<string, number>();
  for (const lib of all(cs, 'component_lib')) for (const e of lib.children) if (!KNOWN.has(e.local)) other.set(e.local, (other.get(e.local) || 0) + 1);
  for (const [k, n] of other) row(k, 'component', '-', 'unmapped', `${n} element(s) not read`);
  for (const rc of all(cs, 'reason_code')) if (rc.parent?.local === 'component_lib') row(nameOf(rc), 'reason code', `reason ${nameOf(rc)}`, 'mapped');
  return { model, report };
}

/** Embed the runtime and the model in one Script rule source that runs the given calls. */
export function stepSource(model: any, calls: (string | number | null)[], fieldMap: any = null) {
  return `const MODEL = ${JSON.stringify(model)};
var __name = (f, _n) => f; // some build tools wrap functions in __name(); the runtime needs nothing else
const RT = (${createStrategyRuntime.toString()})();
const FM = ${JSON.stringify({ ...(fieldMap || {}), inputs: fieldMap?.inputs || [], outputs: fieldMap?.outputs || [] })};
const IN = input || {};
if (IN._stopped) return {};
// what earlier steps worked out is kept under _state so the next call continues from it; the field map turns this
// project's words into the legacy data paths (and back); with no map the input is read by its legacy paths, flat or nested,
// and the values the strategy set are given by their own names
const own = { inputs: Object.keys(MODEL.chars || {}).map(p => ({ from: p, to: p })) };
const start = Object.assign({}, IN, FM.inputs.length ? {} : RT.mapIn(own, IN), IN._state || {}, FM.inputs.length ? RT.mapIn(FM, IN) : {});
delete start._state;
const r = RT.run(MODEL, start, { calls: ${JSON.stringify(calls)}, date: IN.decisionDate || IN._decisionDate || undefined, stopWhen: FM.stopWhen || null });
const out = Object.assign({ _state: r.state }, FM.outputs.length ? RT.mapOut(FM, r.state) : RT.setValues(r.state, start, MODEL.callPath));
if (FM.stopWhen && (FM.stopWhen.in || []).includes(r.state[FM.stopWhen.path])) out._stopped = true;
if (Object.keys(r.unknown).length) out._skipped = r.unknown;
return out;`;
}

const OWN = new Set(['reasons', 'reason', 'reasonText', 'outcome', 'decisionResult', 'clear', 'setDecision']);
export const strategyXml: Importer = {
  key: 'strategy-xml', name: 'Strategy design export (XML)', formats: ['.xml'],
  detect: (text: string) => /<client_system[\s>]/.test(text.slice(0, 4000)),
  assumptions: [
    'Root element <client_system> with a <data_universe> of <data_source>/<characteristic> (data_type 1 = number, 2 = text).',
    'Logic lives in <component_lib> elements: user_script_func, derived_data, sub_pop, class_set (base_class_set/interval/range), strategy_table (table/row/col + execution_script), policy_rule, policy_rule_set, score_card, process_flow, subroutine_flow (flow_ref), tree, action_setter, business_objective.',
    'The first process flow under <business_objective_flow> is the entry. A class-set split at its first level is read as the call split; one xRules step is made per call.',
    'Inside a process flow, the <outcome_flow> is the editor\'s leaf template and is not run; process objects run their own step first, then nested objects, then the chosen branch.',
    'A user function\'s parameters are the unqualified names (no dot) its script reads, in order of first use.',
    'Range text in class sets: quoted lists ("A","B"), single numbers, or lo/hi bands like 15000-29999.99, lo-1.99, 30000-high.',
    'Without a field map a step reads its data by the names of the data dictionary and gives the values it set by their own names. A map that gives "reasons" raises the decline codes as reasons of the product.',
    'Dates are compared as day numbers; SYSTEMDATE is the decision date of the case (decisionDate input) or today.',
  ],
  parse(text: string, opts: { name?: string; fieldMap?: any } = {}): ImportPlan {
    const { model, report } = buildModel(text);
    const calls: { name: string; value: any }[] = model.calls && model.calls.length ? model.calls : [{ name: 'Strategy', value: null }];
    // words: only those the field map names (the legacy dictionary stays inside the step scripts)
    const fm = opts.fieldMap || null;
    // names a product gives meaning to itself are no words of the project
    const words = fm ? [...(fm.inputs || []).map((m: any) => ({ term: m.from, path: m.from, type: model.chars[m.to]?.type === 1 ? 'number' : 'text' })),
      ...(fm.outputs || []).filter((m: any) => !OWN.has(m.to)).map((m: any) => ({ term: m.to, path: m.to, type: model.chars[m.from]?.type === 1 ? 'number' : 'text' }))] : [];
    // a path that stands nowhere in the file is never read or set; one that a script sets need not be in the dictionary
    const inFile = (p: string) => !!model.chars[p] || text.includes(p) || text.includes(esc(p));
    if (fm) for (const p of [...(fm.inputs || []).map((m: any) => m.to), ...(fm.outputs || []).map((m: any) => m.from)]) if (!inFile(String(p))) report.push({ source: String(p), kind: 'field map', target: '-', status: 'unmapped', note: 'not in the file' });
    if (fm) for (const m of fm.outputs || []) if (['outcome', 'reason', 'reasonText', 'decisionResult'].includes(m.to)) report.push({ source: String(m.from), kind: 'field map', target: m.to, status: 'unmapped', note: 'the product works this out from its reasons. Map codes to reasons, or a decision to setDecision' });
    const tables = [
      ...Object.entries<any>(model.tables).map(([n, t]) => {
        const fields = (t.controls as string[]).filter(c => Object.values<any>(t.rows).some(r => r[c] !== undefined));
        return { name: n, type: 'DECISION_TABLE' as const, definition: { hitPolicy: 'FIRST', inputs: [{ name: `${n} row`, type: 'string' }], outputs: fields.map(f => ({ name: f, type: Object.values<any>(t.rows).every(r => r[f] === undefined || /^-?[\d.]+$/.test(r[f])) ? 'number' : 'string' })),
          rules: Object.entries<any>(t.rows).map(([rn, cells], i) => ({ id: `r${i + 1}`, inputs: [`= ${rn}`], outputs: fields.map(f => (cells[f] !== undefined && /^-?[\d.]+$/.test(cells[f]) ? Number(cells[f]) : cells[f] ?? null)) })) } };
      }),
      ...model.classsets.map((c: any) => ({ name: `Bands: ${c.name}`, type: 'DECISION_TABLE' as const, definition: { hitPolicy: 'FIRST', inputs: [{ name: c.char, type: c.type === 1 ? 'number' : 'string' }], outputs: [{ name: `${c.name} band`, type: 'string' }],
        rules: c.intervals.map((iv: any, i: number) => ({ id: `r${i + 1}`, inputs: [iv.others ? 'else' : bandCell(iv.ranges, c.type)], outputs: [iv.outcome] })) } })),
    ];
    // a reason leads where the category of its rule leads: in the words of the map, else when the category is an outcome by name
    const category = new Map<string, string>(); for (const rs of Object.values<any>(model.ruleSets)) for (const m of rs.map) if (!category.has(m.rule)) category.set(m.rule, m.category);
    const decided = Object.assign({}, ...(fm?.outputs || []).filter((m: any) => m.to === 'setDecision').map((m: any) => m.values || {}));
    const outcomeOf = (rule: string): string | undefined => { const c = category.get(rule) || ''; return decided[c] || ['Decline', 'Refer', 'Reject', 'Cancel', 'Pending'].find(o => o.toLowerCase() === c.toLowerCase()); };
    const reasons = Array.from(new Map(Object.entries<any>(model.policyRules).filter(([, p]) => p.code).map(([n, p]) => [p.code as string, { code: p.code as string, text: n, outcome: outcomeOf(n) }])).values());
    return {
      importer: 'strategy-xml', name: opts.name || 'Imported strategy',
      topics: [{ name: opts.name || 'Imported strategy', steps: calls.map((c, i) => ({ name: c.name, rules: [{ name: `${c.name} (imported)`, type: 'SCRIPT' as const, definition: { source: stepSource(model, [c.value], fm), language: 'javascript', timeoutMs: 20000 }, imported: { kind: 'strategy-step', call: c.value, index: i } }] })) }],
      reference: tables, words, reasons, report, model,
      fields: Object.entries<any>(model.chars).map(([path, c]) => ({ path, type: c.type === 1 ? 'number' as const : 'text' as const })),
    };
  },
};

function bandCell(ranges: string[], type: number) {
  const parts = ranges.map(r => {
    const s = String(r).trim();
    if (s.startsWith('"')) return s.split(',').map(x => x.trim().replace(/^"|"$/g, '')).join(', ');
    const m = s.match(/^(lo|low|-?[\d.]+)\s*-\s*(hi|high|-?[\d.]+)$/i);
    if (m) { const lo = /^lo/i.test(m[1]), hi = /^hi/i.test(m[2]); return lo && hi ? 'else' : lo ? `<= ${m[2]}` : hi ? `>= ${m[1]}` : `BTW ${m[1]} AND ${m[2]}`; }
    return s;
  });
  if (parts.length === 1 && /^(<=|>=|BTW|else)/.test(parts[0])) return parts[0];
  const items = parts.join(', ');
  return items.includes(',') ? `IN ${items}` : `= ${items}`;
}
