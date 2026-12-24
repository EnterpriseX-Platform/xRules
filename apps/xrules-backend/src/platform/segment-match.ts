// Which requests belong to a segment of a project: conditions over the fields of a request, and all of them hold.
// Nothing here reads the database, so the worker threads of a simulation, the data sets and the hourly figures use the same test. The rules
// engine has it too (src/sim/segments.rs); both are held to one list of cases, apps/xrules-engine/tests/fixtures/segments.json.
import { createHash } from 'node:crypto';
import { ValidationError } from '../utils/errors.js';
import { answer, inputOf, num, type Bins, type Profile } from './drift.js';

export const SEG_OPS = ['eq', 'ne', 'in', 'notin', 'gt', 'gte', 'lt', 'lte', 'between', 'filled', 'empty'] as const;
export type SegOp = (typeof SEG_OPS)[number];
/** value: a text, number or yes/no; a list for in and notin; [from, up to] for between; none for filled and empty. A bound is a number or a day (YYYY-MM-DD). */
export interface SegRule { field: string; op: SegOp; value?: any }
/** A segment as a run or an hour uses it. */
export interface NamedSegment { id: string; name: string; rules: SegRule[] }

/** The rows of a run that are not in the segment. */
export const OTHERS = 'All others';
/** The name of a segment among the break-downs of a run, where the others are fields of the request. */
export const namedKey = (s: { id: string }) => `segment:${s.id}`;
/** The segments for the rules engine, as a step of a kind of its own: an engine from before them refuses the plan instead of leaving their figures out. */
export const segmentsStep = (named: NamedSegment[]) => ({ kind: 'segments', name: 'Segments', list: named.map(s => ({ key: namedKey(s), name: s.name, rules: s.rules })) });
/** The figures of a run with the names of its segments, each segment before the rows that are not in it. */
export function withNames(figures: { field: string; rows: any[] }[], named: NamedSegment[]): any[] {
  return figures.map(f => { const s = named.find(x => namedKey(x) === f.field); return s ? { ...f, name: s.name, rows: [...f.rows].sort((a, b) => Number(a.value === OTHERS) - Number(b.value === OTHERS)) } : f; });
}
/** The segments that were not asked about every row of a run: a copy of the server from before them decided a part of it. Their figures would be too low without saying so. */
export const partly = (seg: Record<string, Record<string, { n: number }>>, named: NamedSegment[], rows: number) => named.filter(s => Object.values(seg[namedKey(s)] || {}).reduce((n, c) => n + c.n, 0) !== rows);

const isDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s)) && new Date(s).toISOString().startsWith(s);
/** The first day a text starts with ("2026-02-01T10:00:00Z"), as text; days compare as text. */
const dayOf = (v: any): string | null => { const s = typeof v === 'string' ? v.trim() : ''; return /^\d{4}-\d{2}-\d{2}(\D|$)/.test(s) ? s.slice(0, 10) : null; };

function bound(v: any, field: string): number | string {
  const x = num(v); if (x !== null) return x;
  if (typeof v === 'string' && isDay(v.trim())) return v.trim();
  throw new ValidationError(`"${field}" is compared with a number or a day (YYYY-MM-DD)`);
}
function word(v: any, field: string): string | number | boolean {
  if (typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) return v;
  if (typeof v === 'string' && v.trim() && v.length <= 200) return v.trim();
  throw new ValidationError(`Give "${field}" a value of up to 200 characters`);
}
/** The conditions as they are kept, or what is wrong with them. */
export function checkRules(rules: unknown): SegRule[] {
  if (!Array.isArray(rules) || !rules.length) throw new ValidationError('Add a condition');
  if (rules.length > 20) throw new ValidationError('A segment has at most 20 conditions');
  return rules.map((r: any) => {
    const field = typeof r?.field === 'string' ? r.field.trim() : '';
    if (!field || field.length > 200 || field.startsWith('_')) throw new ValidationError('Choose a field for every condition');
    const op = r.op as SegOp; if (!SEG_OPS.includes(op)) throw new ValidationError(`"${field}" has an unknown condition`);
    if (op === 'filled' || op === 'empty') return { field, op };
    if (op === 'in' || op === 'notin') {
      if (!Array.isArray(r.value) || !r.value.length || r.value.length > 200) throw new ValidationError(`Give "${field}" 1 to 200 values`);
      return { field, op, value: r.value.map((x: any) => word(x, field)) };
    }
    if (op === 'between') {
      const [a, b] = Array.isArray(r.value) && r.value.length === 2 ? r.value.map((x: any) => bound(x, field)) : [null, null];
      if (a === null || b === null || typeof a !== typeof b || !(a < b)) throw new ValidationError(`Give "${field}" a start and a later end`);
      return { field, op, value: [a, b] };
    }
    return { field, op, value: op === 'eq' || op === 'ne' ? word(r.value, field) : bound(r.value, field) };
  });
}

/** A field of a request: under the whole name first, else step by step. Only what the request holds itself. */
function valueOf(input: any, field: string): any {
  const own = (o: any, k: string) => (o !== null && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined);
  const whole = own(input, field); if (whole !== undefined) return whole;
  return field.split('.').reduce<any>(own, input);
}
/** Also a number that is none (a file may hold NaN): on its way to the rules engine it is null. */
const blank = (v: any): boolean => v === undefined || v === null || (typeof v === 'number' && !Number.isFinite(v)) || (typeof v === 'string' && !v.trim()) || (Array.isArray(v) && v.every(blank));
const single = (v: any) => v !== null && v !== undefined && typeof v !== 'object';
const yesNo = (v: any): boolean | null => { const s = String(v).trim().toLowerCase(); return ['true', 'yes', '1'].includes(s) ? true : ['false', 'no', '0'].includes(s) ? false : null; };
/** A number, or a text that is one; "007" is a code. */
const figure = (v: any): number | null => (typeof v === 'string' && /^\s*-?0\d/.test(v) ? null : num(v));
function same(a: any, b: any): boolean {
  if (typeof a === 'boolean' || typeof b === 'boolean') { const x = yesNo(a); return x !== null && x === yesNo(b); }
  const x = figure(a), y = figure(b); if (x !== null && y !== null) return x === y;
  return String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
}
/** Less than (-1), at (0) or above (1) a bound; null when the two do not compare. */
function against(v: any, b: any): number | null {
  const x: any = typeof b === 'string' ? dayOf(v) : num(v);
  return x === null ? null : x < b ? -1 : x > b ? 1 : 0;
}
function holds(r: SegRule, input: any): boolean {
  const v = valueOf(input, r.field);
  if (r.op === 'filled') return !blank(v);
  if (r.op === 'empty') return blank(v);
  if (blank(v)) return r.op === 'ne' || r.op === 'notin';
  const has = (w: any) => (Array.isArray(v) ? v : [v]).some(x => single(x) && same(x, w));
  const at = (b: any) => against(v, b);
  switch (r.op) {
    case 'eq': return has(r.value);
    case 'ne': return !has(r.value);
    case 'in': return r.value.some(has);
    case 'notin': return !r.value.some(has);
    case 'gt': return at(r.value) === 1;
    case 'gte': { const c = at(r.value); return c === 0 || c === 1; }
    case 'lt': return at(r.value) === -1;
    case 'lte': { const c = at(r.value); return c === 0 || c === -1; }
    case 'between': { const c = at(r.value[0]); return (c === 0 || c === 1) && at(r.value[1]) === -1; }
    default: return false;
  }
}
/** The request (an API call as it was kept, or the data itself) is in the segment. */
export function matches(rules: SegRule[], input: any): boolean { const i = inputOf(input); return rules.every(r => holds(r, i)); }

/** The mark of what a segment says: figures counted under another one are not its own. */
export const revOf = (rules: SegRule[]) => createHash('sha1').update(JSON.stringify(rules.map(r => [r.field, r.op, r.value ?? null]))).digest('hex').slice(0, 16);
/** The name of its figures in an hour (decision_rollups.segments). */
export const segKey = (s: Pick<NamedSegment, 'id' | 'rules'>) => `${s.id}:${revOf(s.rules)}`;
/** One decision in the figures of an hour. `of`: how many decisions the segment was asked about, in it or not, since an hour may be half over when a segment is new. */
export function addSegments(to: Record<string, Bins>, list: { key: string; rules: SegRule[] }[], p: Profile, input: any, output: any, failed: boolean) {
  const a = failed ? null : answer(output), outcome = (a?.outcome ?? 'No outcome').toLowerCase();
  const approved = !!a && p.approveOutcomes.some(x => x.toLowerCase() === outcome), limit = a && p.limitField ? num(a.get(p.limitField)) : null;
  for (const s of list) {
    const c = (to[s.key] ||= { of: 0, n: 0, errors: 0, approved: 0, limitSum: 0, limitN: 0 }); c.of++; if (!matches(s.rules, input)) continue;
    c.n++; if (!a) { c.errors++; continue; }
    if (approved) c.approved++;
    if (limit !== null) { c.limitSum += limit; c.limitN++; }
  }
}
