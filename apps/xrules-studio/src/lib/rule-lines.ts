// The lines of a product's rules as text: Find (a rule, a field or a number) and the list of rules in the order they run.
// Works on the definitions the page already holds; nothing here asks the server.
import { kindName } from './kinds';
import { isDated } from '../components/rule/lineDates';
import { rowSentence } from '../components/review/sentences';
import { wordsInline } from './formulaWords';
import { condText, isAnyCond, tableSummary, valText, type RuleTable } from './ruleTables';

type Label = (path: string) => string;
/** `n`: the line's number in the editor (?line=n), from 1; none when the editor has no numbered lines. `raw`: its values as stored. */
export type Line = { n?: number; id?: string; text: string; raw: any };

const kindOf = (d: any) => String(d?.type || '').toUpperCase();
const cellSet = (v: any) => v !== null && v !== undefined && !/^\s*(-|any|else)?\s*$/i.test(String(v));

/** One entry per line of a decision table or a calculation, as the editor numbers them. Other kinds have none. */
export function ruleLines(d: any, label: Label): Line[] {
  const def = d?.definition || {};
  if (kindOf(d) === 'DECISION_TABLE') {
    const ins: any[] = def.inputs || [], outs: any[] = def.outputs || [], rows: any[] = def.rules || [];
    return rows.map((r, i) => ({ n: i + 1, id: r?.id, text: rowSentence(def, r, label, i === rows.length - 1),
      // the columns this line really uses, by name, so a field is found by its path too; an "any" cell says nothing
      raw: { if: ins.map((c, k) => [c?.name, r?.inputs?.[k]]).filter(x => cellSet(x[1])), match: r?.match, or: r?.or, more: r?.more,
        then: outs.map((c, k) => [c?.name, r?.outputs?.[k]]).filter(x => x[1] !== null && x[1] !== undefined && x[1] !== ''), reasons: r?.reasons, clear: r?.clear, decision: r?.decision, ...(isDated(r) && { valid: [r.validFrom, r.validTo] }) } }));
  }
  if (kindOf(d) === 'FORMULA' && Array.isArray(def.lines)) return def.lines.map((l: any, i: number) => ({ n: i + 1, id: l?.id,
    text: `${label(String(l?.name || ''))} = ${l?.table ? tableSummary(l.table as RuleTable, label) : wordsInline(String(l?.expr ?? ''), label)}`,
    raw: { name: l?.name, expr: l?.table ? undefined : l?.expr, table: l?.table } }));
  return [];
}

/** The same lines for Find: a table inside a calculation gives one entry per row of it, a scorecard one per band. */
export function searchLines(d: any, label: Label): Line[] {
  const def = d?.definition || {};
  if (kindOf(d) === 'SCORECARD') return (def.attributes || []).flatMap((a: any) => (a?.bands || []).map((b: any) => ({ text: `${label(String(a?.name || ''))} ${matchText(b?.match)} gives ${b?.points ?? 0} points`, raw: [a?.name, b?.match, b?.points] })))
    .concat((def.thresholds || []).map((t: any) => ({ text: `Score from ${t?.score} gives ${t?.decision}`, raw: [t?.score, t?.decision] })));
  if (kindOf(d) === 'LOOKUP') return (def.rows || []).map((r: any) => ({ text: Object.entries(r || {}).map(([k, v]) => `${label(k)} ${v}`).join(', '), raw: r }));
  return ruleLines(d, label).flatMap(l => (l.raw?.table ? tableRows(l, label) : [l]));
}

function matchText(m: any): string {
  if (!m || typeof m !== 'object') return '';
  if (Array.isArray(m.btw)) return `${m.btw[0]} to ${m.btw[1]}`;
  if (Array.isArray(m.in)) return m.in.join(', ');
  const [k, v] = Object.entries(m)[0] || [];
  return `${({ eq: '', lt: 'less than ', lte: 'at most ', gt: 'more than ', gte: 'at least ' } as Record<string, string>)[String(k)] ?? ''}${v ?? ''}`;
}

function tableRows(l: Line, label: Label): Line[] {
  const t = l.raw.table as RuleTable; const at = `${label(String(l.raw.name || ''))}: `;
  const row = (text: string, raw: any): Line => ({ n: l.n, id: l.id, text: at + text, raw: [l.raw.name, raw] });
  const when = (w: string, c: any) => (isAnyCond(c) ? '' : `${label(w)} ${condText(c)}`);
  if (t.kind === 'points') return (t.attrs || []).flatMap(a => (a.bins || []).map(b => row(`${label(a.word)} ${condText(b.when)} gives ${b.points} points${b.reason ? `, reason ${b.reason}` : ''}`, [a.word, b.when, b.points, b.reason])));
  if (t.kind === 'lookup') return [...(t.rows || []).map(r => row(`${(t.inputs || []).map((w, i) => when(w, r.when?.[i])).filter(Boolean).join(', ') || 'any'} gives ${(r.then || []).map(v => valText(v)).join(', ')}`, [t.inputs, r.when, r.then])),
    ...(t.otherwise ? [row(`otherwise ${t.otherwise.map(v => valText(v)).join(', ')}`, t.otherwise)] : [])];
  if (t.kind === 'grid') return (t.rows || []).flatMap((r, i) => (t.cols || []).map((c, k) => row(`${label(t.row)} ${condText(r)}, ${label(t.col)} ${condText(c)} gives ${valText(t.values?.[i]?.[k])}`, [t.row, t.col, r, c, t.values?.[i]?.[k]])));
  return [row(tableSummary(t, label), t)];
}

// ---- Find ----

/** What was typed: a number is compared as a number (15000 finds 15,000 and ">= 15000", never 150000), anything else as text. */
export type Find = { text: string; nums: number[] };
export function parseFind(q: string): Find {
  const text = q.trim().replace(/\s+/g, ' ').toLowerCase();
  const m = text.match(/^-?((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s*(%?)$/);
  // 001 is a code, not the number 1
  if (!m || /^0\d/.test(m[1])) return { text, nums: [] };
  const n = Number(m[1].replace(/,/g, ''));
  // 40% is stored as 40 or as 0.4
  return { text, nums: m[2] ? [n, Math.round(n * 1e10) / 1e12] : [n] };
}

const NUMBER = /(?<![\w.])\d+(?:\.\d+)?(?![\w]|\.\d)/g;
/** Every number held by a value, whatever its shape. Ids are left out; codes with a leading zero are text. */
export function numbersOf(v: any, key = ''): number[] {
  if (v === null || v === undefined || key === 'id') return [];
  if (typeof v === 'number') return [Math.abs(v)];
  if (typeof v === 'string') {
    // "15,000" alone in a cell is one number; in "IN 100,200" and "MIN(100,200)" the comma separates two
    const s = /^\s*[<>=!]*\s*-?\d{1,3}(,\d{3})+(\.\d+)?\s*$/.test(v) ? v.replace(/,/g, '') : v;
    return (s.match(NUMBER) || []).filter(x => !/^0\d/.test(x)).map(Number);
  }
  if (Array.isArray(v)) return v.flatMap(x => numbersOf(x));
  return typeof v === 'object' ? Object.entries(v).flatMap(([k, x]) => numbersOf(x, k)) : [];
}
const wordsOf = (v: any, key = ''): string[] => v === null || v === undefined || key === 'id' ? [] : typeof v === 'object' ? (Array.isArray(v) ? v.flatMap(x => wordsOf(x)) : Object.entries(v).flatMap(([k, x]) => wordsOf(x, k))) : [String(v).toLowerCase()];
const near = (a: number, b: number) => Math.abs(a - b) < 1e-9;
const hits = (f: Find, raw: any, text = '') => f.nums.length ? numbersOf(raw).some(n => f.nums.some(x => near(x, n))) : text.toLowerCase().includes(f.text) || wordsOf(raw).some(w => w.includes(f.text));

/** `lines`: the lines that hold it. `inside`: found in a rule that has no lines to list (a tree, a script, a strategy). */
export type Found = { byName: boolean; lines: Line[]; inside: boolean };
export function findInRule(d: any, q: string, label: Label): Found | null {
  const f = parseFind(q); if (!f.text) return null;
  const lines = searchLines(d, label); const found = lines.filter(l => hits(f, l.raw, l.text));
  const byName = String(d?.name || '').toLowerCase().includes(f.text) || (!f.nums.length && givesOf(d).some(p => p.toLowerCase().includes(f.text) || label(p).toLowerCase().includes(f.text)));
  // a flow's boxes carry their place on the canvas, which is not a number anyone looks for
  const rest = d?.kind === 'flow' ? (d.graph?.nodes || []).map((n: any) => n?.data) : d?.definition;
  const inside = !lines.length && hits(f, rest);
  return byName || inside || found.length ? { byName, lines: found, inside } : null;
}

/** The text cut into parts, the ones that match marked. */
export function marked(text: string, q: string): { t: string; hit: boolean }[] {
  const f = parseFind(q); if (!f.text) return [{ t: text, hit: false }];
  const re = f.nums.length ? /(?<![\w.])\d[\d,]*(?:\.\d+)?/g : new RegExp(f.text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
  const out: { t: string; hit: boolean }[] = []; let at = 0;
  for (const m of Array.from(text.matchAll(re))) {
    const t = f.nums.length ? m[0].replace(/,+$/, '') : m[0];
    if (f.nums.length && !f.nums.some(x => near(x, Number(t.replace(/,/g, ''))))) continue;
    if (m.index! > at) out.push({ t: text.slice(at, m.index!), hit: false });
    out.push({ t, hit: true }); at = m.index! + t.length;
  }
  if (at < text.length) out.push({ t: text.slice(at), hit: false });
  return out;
}

// ---- the list of a product's rules ----

/** The words a rule gives, by path. A calculation's last line is its result, so it comes first. */
export function givesOf(d: any): string[] {
  const def = d?.definition || {};
  const names: any[] = d?.kind === 'flow' ? (d.graph?.nodes || []).filter((x: any) => x?.type === 'output').map((x: any) => x.data?.label)
    : kindOf(d) === 'FORMULA' ? (def.lines || []).map((l: any) => l?.name).reverse() : (def.outputs || []).map((o: any) => o?.name);
  return Array.from(new Set(names.filter(Boolean).map(String)));
}
/** The same in words: "credit line and 3 more", "reasons, outcome". */
export function givesText(d: any, label: Label): string {
  const rows: any[] = kindOf(d) === 'DECISION_TABLE' ? d.definition?.rules || [] : [];
  const all = [...givesOf(d).map(label), ...(rows.some(r => r?.reasons?.length) ? ['reasons'] : []), ...(rows.some(r => r?.decision) ? ['outcome'] : [])];
  return all.length > 2 ? `${all[0]} and ${all.length - 1} more` : all.join(', ');
}
/** A rule of the product whose lines this team may not view: the product names it, the server sends no lines. */
export const unseen = (d: any) => d?.canView === false;
export const cannotView = (d: any) => `Your team cannot view this ${kindName(d?.type).toLowerCase()}`;
export const lineCount = (d: any): number | null => unseen(d) ? null : kindOf(d) === 'DECISION_TABLE' ? (d.definition?.rules || []).length : kindOf(d) === 'FORMULA' ? (d.definition?.lines || []).length : null;

export type Numbered = { n: number; d: any; group: string };
export type Group = { title: string; boxes: Numbered[]; q?: string; stageId?: string };
const QUESTIONS: [string, string][] = [['qualify', 'Who qualifies'], ['amount', 'How much'], ['choose', 'Which one']];
/** The rules in the order they run, by step or by question, numbered through; rules in no step come last. */
export function productGroups(topic: any, ds: any[]): Group[] {
  let n = 0; const num = (group: string) => (d: any): Numbered => ({ n: ++n, d, group });
  if (topic?.shape !== 'steps') return QUESTIONS.map(([q, name], i) => ({ title: `${i + 1} · ${name}`, q, boxes: ds.filter(d => d.question === q).map(num(name)) }));
  const placed = new Set<string>();
  const out: Group[] = (topic.stages || []).map((s: any, i: number) => ({ title: `${i + 1} · ${s.name}`, stageId: s.id,
    boxes: (s.items || []).map((id: string) => ds.find(d => d.id === id)).filter((d: any) => d && !placed.has(d.id)).map((d: any) => { placed.add(d.id); return num(s.name)(d); }) }));
  const loose = ds.filter(d => !placed.has(d.id));
  return loose.length ? [...out, { title: 'Not in a step', boxes: loose.map(num('')) }] : out;
}
