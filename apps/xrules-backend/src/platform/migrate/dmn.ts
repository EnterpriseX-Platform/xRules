// DMN 1.3 import and export: decision tables, literal expressions (FEEL, the subset below) and the decision
// requirements graph (DRD). What does not map is listed in the import report, never dropped silently.
//
// FEEL subset read: numbers, strings, true/false/null, names (spaces allowed), + - * / **, = != < > <= >=, and/or/not(),
// if … then … else, and the functions min max sum mean count floor ceiling decimal round exp log. Other functions
// (string length, substring, abs, …) are reported as unmapped. Unary tests in table cells: "-", literals, lists "a","b", < <= > >= n,
// ranges [a..b] (a..b] [a..b) (a..b), not(…), null.
// Not read: boxed contexts, invocations, relations, lists as values, function definitions, BKMs, decision services,
// for / some / every, filters, dates/durations and other FEEL types. Each one is a report row with status "unmapped".
import { parseXml, kids, kid, txt, all, esc, type XNode } from './xml.js';
import type { Importer, ImportPlan, MapRow, PlanRule } from './types.js';
import { ValidationError } from '../../utils/errors.js';
import { hasDates, isDated } from '../../services/effective.js';

export const pathOf = (name: string) => String(name || '').trim().replace(/[^\p{L}\p{M}\p{N}_.]+/gu, '_').replace(/^_+|_+$/g, '');

// ---------- FEEL expressions → xRules formula text
const FN: Record<string, string> = { min: 'MIN', max: 'MAX', sum: 'SUM', mean: 'AVG', count: 'COUNT', decimal: 'ROUND', round: 'ROUND', floor: 'ROUNDDOWN', ceiling: 'ROUNDUP', exp: 'EXP', log: 'LN' };
export function feelToFormula(src: string, names: string[]): { expr: string; ok: boolean; why?: string } {
  let s = String(src || '').trim();
  if (!s) return { expr: '', ok: false, why: 'empty expression' };
  if (/\b(for|some|every|function)\b|\{|\[[^\]]*\]\s*\.|\b(date|time|duration|date and time)\s*\(/.test(s)) return { expr: s, ok: false, why: 'uses FEEL beyond the supported subset' };
  // names with spaces first (longest first), outside strings
  const parts = s.split(/("(?:[^"\\]|\\.)*")/);
  const sorted = [...names].sort((a, b) => b.length - a.length);
  for (let i = 0; i < parts.length; i += 2) {
    let p = parts[i];
    for (const n of sorted) if (/\s/.test(n)) p = p.split(n).join(pathOf(n));
    p = p.replace(/\bnot\s*\(/g, 'NOT(').replace(/\*\*/g, '^').replace(/!=/g, '<>')
      .replace(/\b(string length|substring|contains|starts with|upper case|lower case)\s*\(/g, (_m, f: string) => `${f.replace(/\s+(\w)/g, (_x, c: string) => c.toUpperCase()).toUpperCase()}(`)
      .replace(/\b([a-z]+)\s*\(/g, (m, f: string) => (FN[f] ? `${FN[f]}(` : m))
      .replace(/\bfloor\(/gi, 'ROUNDDOWN(').replace(/\bnull\b/g, 'null');
    parts[i] = p;
  }
  s = parts.join('');
  const unknownFn = (s.match(/\b([A-Za-z]+)\s*\(/g) || []).map(x => x.replace(/\s*\($/, '')).find(f => !['MIN', 'MAX', 'SUM', 'AVG', 'COUNT', 'ROUND', 'ROUNDDOWN', 'ROUNDUP', 'NOT', 'IF', 'LN', 'EXP'].includes(f));
  if (unknownFn) return { expr: s, ok: false, why: `function ${unknownFn} has no xRules equivalent` };
  return { expr: s, ok: true };
}

// ---------- unary tests (decision table input cells) → xRules cells
export function unaryToCell(src: string): { cell: string; ok: boolean; why?: string } {
  const s = String(src ?? '').trim();
  if (s === '' || s === '-') return { cell: '', ok: true };
  if (s === 'null') return { cell: 'NULL', ok: true };
  const neg = s.match(/^not\s*\((.*)\)$/);
  if (neg) { const inner = unaryToCell(neg[1]); if (!inner.ok) return inner; const c = inner.cell; if (c.startsWith('= ')) return { cell: `!= ${c.slice(2)}`, ok: true }; if (c.startsWith('IN ')) return { cell: `!IN ${c.slice(3)}`, ok: true }; if (c === 'NULL') return { cell: 'NOT NULL', ok: true }; if (c.startsWith('BTW')) return { cell: `!${c}`, ok: true }; return { cell: c, ok: false, why: 'not(…) around a comparison' }; }
  const rng = s.match(/^([[(\]])\s*(-?[\d.]+)\s*\.\.\s*(-?[\d.]+)\s*([\])[])$/);
  if (rng) {
    const lo = rng[1] === '[', hi = rng[4] === ']';
    if (lo && hi) return { cell: `BTW ${rng[2]} AND ${rng[3]}`, ok: true };
    if (!lo && hi) return { cell: `BTW LO ${rng[2]} AND ${rng[3]}`, ok: true };
    if (lo && !hi) return { cell: `BTW RO ${rng[2]} AND ${rng[3]}`, ok: true };
    return { cell: `BTW LO ${rng[2]} AND ${rng[3]}`, ok: false, why: 'open range on both ends: upper end kept closed' };
  }
  const cmp = s.match(/^(<=|>=|<|>|=|!=)\s*(.+)$/);
  if (cmp) return { cell: `${cmp[1]} ${unq(cmp[2])}`, ok: true };
  const items = splitTop(s);
  if (items.length > 1) { const sub = items.map(unaryToCell); if (sub.every(x => x.ok && x.cell.startsWith('= '))) return { cell: `IN ${sub.map(x => x.cell.slice(2)).join(', ')}`, ok: true }; return { cell: s, ok: false, why: 'list mixing ranges and comparisons' }; }
  if (/^"(.*)"$/.test(s) || /^-?[\d.]+$/.test(s) || /^(true|false)$/.test(s)) return { cell: `= ${unq(s)}`, ok: true };
  return { cell: s, ok: false, why: 'expression in a table cell' };
}
const unq = (s: string) => String(s).trim().replace(/^"(.*)"$/, '$1');
function splitTop(s: string) { const out: string[] = []; let d = 0, q = false, cur = ''; for (const ch of s) { if (ch === '"') q = !q; if (!q && (ch === '(' || ch === '[')) d++; if (!q && (ch === ')' || ch === ']')) d--; if (!q && d === 0 && ch === ',') { out.push(cur.trim()); cur = ''; } else cur += ch; } if (cur.trim()) out.push(cur.trim()); return out; }
const outVal = (s: string) => { const t = String(s ?? '').trim(); if (t === '' || t === '-' || t === 'null') return null; if (/^"(.*)"$/.test(t)) return t.slice(1, -1); if (/^-?[\d.]+$/.test(t)) return Number(t); if (t === 'true' || t === 'false') return t === 'true'; return t; };
const HIT: Record<string, string> = { UNIQUE: 'UNIQUE', FIRST: 'FIRST', ANY: 'ANY', PRIORITY: 'FIRST', COLLECT: 'COLLECT', 'RULE ORDER': 'COLLECT', 'OUTPUT ORDER': 'COLLECT' };

export const dmn: Importer = {
  key: 'dmn', name: 'DMN 1.3 (decision tables, DRD, FEEL)', formats: ['.dmn', '.xml'],
  detect: (text: string) => /<(\w+:)?definitions[^>]*(omg\.org\/spec\/DMN|dmn)/i.test(text.slice(0, 4000)),
  assumptions: [
    'A <definitions> document in the DMN 1.1–1.3 namespace; decisions are <decision> elements with a <decisionTable> or <literalExpression>.',
    'A decision\'s output name is its variable name (or the decision name); table input columns read the data field named by their inputExpression text.',
    'Hit policies: FIRST and ANY map as they are; UNIQUE maps to FIRST (partial: where two rows match, the first one answers); PRIORITY maps to FIRST in row order (partial); COLLECT and RULE ORDER map to COLLECT; OUTPUT ORDER maps to COLLECT in row order (partial); aggregations are reported as partial.',
    'The DRD orders the steps: every decision runs after the decisions it requires (informationRequirement/requiredDecision).',
    'Names with spaces become data paths with underscores; the original name is kept as the name of the data field.',
  ],
  parse(text: string, opts: { name?: string } = {}): ImportPlan {
    const root = parseXml(text); const defs = all(root, 'definitions')[0];
    if (!defs) throw new Error('Not a DMN file (no <definitions>)');
    const report: MapRow[] = []; const row = (source: string, kind: string, target: string, status: MapRow['status'], note = '') => report.push({ source, kind, target, status, note });
    const decisions = all(defs, 'decision');
    const names = [...all(defs, 'inputData').map(d => d.attrs.name), ...decisions.map(d => kid(d, 'variable')?.attrs.name || d.attrs.name)].filter(Boolean);
    const rules = new Map<string, PlanRule>(); const needs = new Map<string, string[]>();
    for (const d of decisions) {
      const id = d.attrs.id || d.attrs.name; const dname = d.attrs.name || id;
      needs.set(id, kids(d, 'informationRequirement').map(r => (kid(r, 'requiredDecision')?.attrs.href || '').replace(/^#/, '')).filter(Boolean));
      const dt = kid(d, 'decisionTable'); const le = kid(d, 'literalExpression');
      if (dt) {
        const inputs = kids(dt, 'input').map(i => ({ name: pathOf(txt(kid(kid(i, 'inputExpression'), 'text')) || i.attrs.label || 'input'), label: i.attrs.label || txt(kid(kid(i, 'inputExpression'), 'text')), type: /number|integer|double|long/i.test(kid(i, 'inputExpression')?.attrs.typeRef || '') ? 'number' : 'string' }));
        const outputs = kids(dt, 'output').map((o, k, arr) => ({ name: pathOf(o.attrs.name || (arr.length === 1 ? kid(d, 'variable')?.attrs.name || dname : `${dname} ${k + 1}`)), type: /number|integer|double|long/i.test(o.attrs.typeRef || '') ? 'number' : 'string' }));
        const hp = String(dt.attrs.hitPolicy || 'UNIQUE').toUpperCase(); let hitPolicy = HIT[hp] || 'FIRST';
        if (!HIT[hp]) row(`${dname} hit policy ${hp}`, 'hit policy', 'FIRST', 'partial', 'unknown hit policy');
        if (dt.attrs.aggregation) row(`${dname} aggregation ${dt.attrs.aggregation}`, 'hit policy', 'COLLECT', 'partial', 'aggregation is not applied; every matching row is returned');
        if (hp === 'PRIORITY') row(`${dname} hit policy PRIORITY`, 'hit policy', 'FIRST', 'partial', 'rows are taken in order, not by output priority');
        const rs = kids(dt, 'rule').map((r, k) => {
          const ins = kids(r, 'inputEntry').map(e => { const c = unaryToCell(txt(kid(e, 'text'))); if (!c.ok) row(`${dname} rule ${k + 1}: ${txt(kid(e, 'text'))}`, 'table cell', c.cell, 'unmapped', c.why); return c.cell; });
          const outs = kids(r, 'outputEntry').map(e => outVal(txt(kid(e, 'text'))));
          return { id: r.attrs.id || `r${k + 1}`, inputs: ins, outputs: outs, ...(txt(kid(r, 'description')) && { note: txt(kid(r, 'description')) }) };
        });
        if (hitPolicy === 'UNIQUE') { hitPolicy = 'FIRST'; if (rs.length > 1) row(`${dname} hit policy UNIQUE`, 'hit policy', 'FIRST', 'partial', 'where two rows match, the first one answers; the original refuses such a case'); }
        if (hp === 'OUTPUT ORDER') row(`${dname} hit policy OUTPUT ORDER`, 'hit policy', 'COLLECT', 'partial', 'the matching rows come in the order of the table, not by the priority of their outputs');
        rules.set(id, { name: dname, type: 'DECISION_TABLE', definition: { hitPolicy, inputs, outputs, rules: rs } });
        row(dname, 'decision table', `decision table "${dname}"`, 'mapped', `${rs.length} rules, ${inputs.length} inputs, ${outputs.length} outputs`);
      } else if (le) {
        const f = feelToFormula(txt(kid(le, 'text')), names);
        const out = pathOf(kid(d, 'variable')?.attrs.name || dname);
        rules.set(id, { name: dname, type: 'FORMULA', definition: { lines: [{ name: out, expr: f.expr }] } });
        row(dname, 'literal expression', `calculation "${dname}"`, f.ok ? 'mapped' : 'unmapped', f.why || '');
      } else {
        const what = d.children.find(c => !['variable', 'informationRequirement', 'knowledgeRequirement', 'authorityRequirement', 'question', 'allowedAnswers', 'description', 'extensionElements'].includes(c.local));
        row(dname, 'decision', '-', 'unmapped', what ? `${what.local} is not supported` : 'no decision logic');
      }
    }
    for (const x of all(defs, 'businessKnowledgeModel')) row(x.attrs.name || x.attrs.id, 'business knowledge model', '-', 'unmapped', 'BKMs are not imported; inline the logic in the decision');
    for (const x of all(defs, 'decisionService')) row(x.attrs.name || x.attrs.id, 'decision service', '-', 'unmapped', 'the product API serves the whole product');
    for (const x of all(defs, 'inputData')) row(x.attrs.name, 'input data', `data field "${x.attrs.name}"`, 'mapped');
    for (const x of all(defs, 'knowledgeSource')) row(x.attrs.name || x.attrs.id, 'knowledge source', '-', 'partial', 'kept in the report only');
    // DRD order: required decisions first
    const order: string[] = []; const seen = new Set<string>();
    const visit = (id: string) => { if (seen.has(id)) return; seen.add(id); for (const n of needs.get(id) || []) visit(n); if (rules.has(id)) order.push(id); };
    for (const d of decisions) visit(d.attrs.id || d.attrs.name);
    const words = all(defs, 'inputData').map(x => ({ term: x.attrs.name, path: pathOf(x.attrs.name), type: /number|integer|double|long/i.test(kid(x, 'variable')?.attrs.typeRef || '') ? 'number' : 'text' }));
    for (const r of rules.values()) for (const o of (r.definition.outputs || r.definition.lines || [])) words.push({ term: o.name, path: o.name, type: o.type === 'number' ? 'number' : 'text' });
    const name = opts.name || defs.attrs.name || 'Imported DMN';
    return { importer: 'dmn', name, topics: [{ name, steps: order.map(id => ({ name: rules.get(id)!.name, rules: [rules.get(id)!] })) }], words, report };
  },
};

// ---------- export: a topic's decision tables and calculations as DMN 1.3
const cellToUnary = (c: any): string => {
  const s = String(c ?? '').trim(); if (!s || /^else$/i.test(s)) return '-';
  if (/^NULL$/i.test(s)) return 'null'; if (/^(NOT NULL|!NULL)$/i.test(s)) return 'not(null)';
  const lit = (v: string) => (/^-?[\d.]+$/.test(v) || /^(true|false)$/.test(v) ? v : `"${v.replace(/"/g, '\\"')}"`);
  let m = s.match(/^(!?)BTW\s+(LO\s+|RO\s+)?(-?[\d.]+)\s+AND\s+(-?[\d.]+)$/i);
  if (m) { const k = (m[2] || '').trim().toUpperCase(); const r = `${k === 'LO' ? '(' : '['}${m[3]}..${m[4]}${k === 'RO' ? ')' : ']'}`; return m[1] ? `not(${r})` : r; }
  m = s.match(/^(!?IN)\s+(.*)$/i); if (m) { const l = m[2].split(',').map(x => lit(x.trim())).join(','); return m[1].startsWith('!') ? `not(${l})` : l; }
  m = s.match(/^(>=|<=|!=|>|<|=)\s*(.*)$/); if (m) return m[1] === '=' ? lit(m[2]) : m[1] === '!=' ? `not(${lit(m[2])})` : `${m[1]} ${lit(m[2])}`;
  return lit(s);
};
const outLit = (v: any) => (v === null || v === undefined || v === '' ? 'null' : typeof v === 'number' || typeof v === 'boolean' ? String(v) : `"${String(v).replace(/"/g, '\\"')}"`);
const FN_BACK: Record<string, string> = { MIN: 'min', MAX: 'max', SUM: 'sum', AVG: 'mean', COUNT: 'count', ROUND: 'decimal', ROUNDDOWN: 'floor', ROUNDUP: 'ceiling' };
const formulaToFeel = (e: string) => String(e || '').replace(/\b([A-Z]+)\(/g, (m, f: string) => (FN_BACK[f] ? `${FN_BACK[f]}(` : m)).replace(/<>/g, '!=').replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\^/g, m => (m === '^' ? '**' : m));

export function exportDmn(topic: { id: string; name: string }, rules: { id: string; name: string; type: string; definition: any }[]) {
  const nid = (s: string) => `_${String(s).replace(/[^A-Za-z0-9_]/g, '_')}`;
  const produced = new Map<string, string>(); // word → decision id
  const used: { r: typeof rules[number]; outs: string[]; ins: string[] }[] = [];
  const skipped: string[] = [];
  // DMN has no place for the days a line holds: without them the other system would use every line on every day
  const dated = rules.filter(r => isDated(r.definition) || hasDates(r.definition?.rules));
  if (dated.length) throw new ValidationError(`${dated.map(r => `"${r.name}"`).join(', ')} ${dated.length === 1 ? 'has' : 'have'} dates, which DMN cannot hold: take the dates out, or move the product as a bundle`);
  for (const r of rules) {
    const d = r.definition || {};
    if (r.type === 'DECISION_TABLE' && Array.isArray(d.inputs) && Array.isArray(d.rules)) {
      const outs = (d.outputs || []).map((o: any) => String(o.name)); outs.forEach((o: string) => produced.set(o, nid(r.id)));
      used.push({ r, outs, ins: d.inputs.map((i: any) => String(i.name)) });
    } else if (r.type === 'FORMULA' && Array.isArray(d.lines)) {
      const outs = d.lines.map((l: any) => String(l.name)); outs.forEach((o: string) => produced.set(o, nid(r.id)));
      const text = d.lines.map((l: any) => String(l.expr || '')).join(' ');
      used.push({ r, outs, ins: Array.from(new Set((text.match(/[A-Za-z_][\w.]*/g) || []).filter((w: string) => !/^(if|then|else|and|or|not|true|false|null)$/i.test(w) && !/^[A-Z]+$/.test(w)))) });
    } else skipped.push(r.name);
  }
  const inputs = new Set<string>(); for (const u of used) for (const i of u.ins) if (!produced.has(i)) inputs.add(i);
  const req = (u: typeof used[number]) => Array.from(new Set(u.ins)).map(i => produced.has(i) && produced.get(i) !== nid(u.r.id) ? `<informationRequirement id="${nid(u.r.id + '_' + i)}"><requiredDecision href="#${produced.get(i)}"/></informationRequirement>` : inputs.has(i) ? `<informationRequirement id="${nid(u.r.id + '_' + i)}"><requiredInput href="#${nid('in_' + i)}"/></informationRequirement>` : '').join('');
  const body = used.map(u => {
    const d = u.r.definition;
    if (u.r.type === 'DECISION_TABLE') {
      const hp = String(d.hitPolicy || 'FIRST').toUpperCase(); const hitPolicy = hp === 'COLLECT' ? 'COLLECT' : hp === 'ANY' ? 'ANY' : hp === 'UNIQUE' ? 'UNIQUE' : 'FIRST';
      return `<decision id="${nid(u.r.id)}" name="${esc(u.r.name)}">${req(u)}<decisionTable id="${nid(u.r.id + '_t')}" hitPolicy="${hitPolicy}">${
        d.inputs.map((i: any, k: number) => `<input id="${nid(u.r.id + '_i' + k)}" label="${esc(i.label || i.name)}"><inputExpression id="${nid(u.r.id + '_ie' + k)}" typeRef="${i.type === 'number' ? 'number' : 'string'}"><text>${esc(i.name)}</text></inputExpression></input>`).join('')}${
        (d.outputs || []).map((o: any, k: number) => `<output id="${nid(u.r.id + '_o' + k)}" name="${esc(o.name)}" typeRef="${o.type === 'number' ? 'number' : o.type === 'boolean' ? 'boolean' : 'string'}"/>`).join('')}${
        d.rules.map((row: any, k: number) => `<rule id="${nid(u.r.id + '_r' + k)}">${d.inputs.map((_: any, j: number) => `<inputEntry id="${nid(u.r.id + '_r' + k + 'i' + j)}"><text>${esc(cellToUnary(row.inputs?.[j]))}</text></inputEntry>`).join('')}${(d.outputs || []).map((_: any, j: number) => `<outputEntry id="${nid(u.r.id + '_r' + k + 'o' + j)}"><text>${esc(outLit(row.outputs?.[j]))}</text></outputEntry>`).join('')}</rule>`).join('')}</decisionTable></decision>`;
    }
    // a calculation with several lines becomes one decision per line, chained through their names
    return d.lines.map((l: any, k: number) => `<decision id="${k ? nid(u.r.id + '_' + k) : nid(u.r.id)}" name="${esc(k ? l.name : u.r.name)}"><variable name="${esc(l.name)}"/>${k ? '' : req(u)}<literalExpression id="${nid(u.r.id + '_e' + k)}"><text>${esc(formulaToFeel(l.expr))}</text></literalExpression></decision>`).join('');
  }).join('');
  const ins = Array.from(inputs).map(i => `<inputData id="${nid('in_' + i)}" name="${esc(i)}"><variable name="${esc(i)}"/></inputData>`).join('');
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<definitions xmlns="https://www.omg.org/spec/DMN/20191111/MODEL/" id="${nid(topic.id)}" name="${esc(topic.name)}" namespace="https://xrules/dmn/${nid(topic.id)}">${ins}${body}</definitions>\n`;
  return { xml, skipped };
}
