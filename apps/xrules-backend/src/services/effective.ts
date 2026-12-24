// The days a line of a table, or a whole rule, holds: validFrom and validTo in its content (2026-03-01, both days included; none = always).
// They are read against the decision date of the run, so a case of last year is decided with the lines of last year. A line outside its days
// is as if it were not in the table: it does not match, it is no Else line and no second match. The engine does the same (src/sim/table.rs).
import { AppError, ValidationError } from '../utils/errors.js';
import { currentDay, dayOf } from './table-eval.js';

export const DATES = ['validFrom', 'validTo'] as const;
const DAY = 86_400_000;
const given = (v: any) => !(v === undefined || v === null || (typeof v === 'string' && !v.trim()));
export const isDated = (x: any): boolean => !!x && typeof x === 'object' && (given(x.validFrom) || given(x.validTo));
const shown = (day: number) => new Date(day).toISOString().slice(0, 10);

/** One end of the days, as a time; null = open. What is no date stops the rule: it must not hold for ever, nor never. */
function edge(v: any): number | null {
  if (!given(v)) return null; const day = typeof v === 'object' ? null : dayOf(v);
  if (day === null) throw new Error(`"${String(v)}" is not a date`); return day;
}
/** The first and the last day as days since 1970, for the plan of the engine. */
export const spanOf = (x: any): [number | null, number | null] => [x?.validFrom, x?.validTo].map(v => { const d = edge(v); return d === null ? null : d / DAY; }) as [number | null, number | null];
export function inForce(x: any, day: number = currentDay()): boolean {
  if (!isDated(x)) return true; const from = edge(x.validFrom), to = edge(x.validTo);
  return (from === null || day >= from) && (to === null || day < to + DAY);
}
/** Over before this day: it can only be reached by a case of an older day. */
export const isOver = (x: any, day: number): boolean => { const to = edge(x?.validTo); return to !== null && day >= to + DAY; };

// asked for every request: kept with the lines, as the evaluator keeps what it reads of them
const KEPT = new WeakMap<object, { dated: boolean; on: Map<number, any[]> }>();
const keptOf = (lines: any[]) => { let k = KEPT.get(lines); if (!k) KEPT.set(lines, k = { dated: lines.some(isDated), on: new Map() }); return k; };
export const hasDates = (lines: any): boolean => Array.isArray(lines) && keptOf(lines).dated;
/** The lines that hold on the decision date: the same list where no line has dates. */
export function linesInForce(lines: any[]): any[] {
  const k = keptOf(lines); if (!k.dated) return lines;
  const day = Math.floor(currentDay() / DAY); let on = k.on.get(day);
  if (!on) { if (k.on.size > 60) k.on.clear(); k.on.set(day, on = lines.filter(r => inForce(r, day * DAY))); }
  return on;
}

// ---------------------------------------------------------------- where a rule is stored
/** The dates of one line or rule as they are kept, 2026-03-01, whatever way they were written. */
function clean(x: any, of: string, blank: (k: string) => void) {
  for (const k of DATES) if (k in x) {
    if (!given(x[k])) { blank(k); continue; }
    const day = typeof x[k] === 'object' ? null : dayOf(x[k]); if (day === null) throw new ValidationError(`${of}: "${typeof x[k] === 'object' ? JSON.stringify(x[k]) : x[k]}" is not a date`);
    x[k] = shown(day);
  }
  if (x.validFrom && x.validTo && x.validTo < x.validFrom) throw new ValidationError(`${of}: the end date is before the start date`);
}
/** Dates that are none are refused on create, save and import; the others are written one way. what: said before it, of a rule among others. */
export function assertDates(type: any, definition: any, what = '') {
  if (!definition || typeof definition !== 'object') return; const on = what ? `${what}, ` : '';
  // a rule keeps a date that was taken out as null: a rule from the library differs from its source by it
  clean(definition, what || 'This rule', k => { definition[k] = null; });
  if (String(type || '').toUpperCase() !== 'DECISION_TABLE' || !Array.isArray(definition.rules)) return;
  definition.rules.forEach((r: any, i: number) => { if (r && typeof r === 'object') clean(r, `${on}${on ? 'line' : 'Line'} ${i + 1}`, k => { delete r[k]; }); });
}

// ---------------------------------------------------------------- a whole rule
const daysText = (x: any, day: number): string => (isOver(x, day) ? `ended on ${shown(edge(x.validTo)!)}` : `starts on ${shown(edge(x.validFrom)!)}`);
/** Why a step does not run on the decision date, for its product: the product goes on without it. null = it runs. */
export function outOfDays(definition: any): string | null { const day = currentDay(); if (inForce(definition, day)) return null; const s = daysText(definition, day); return s[0].toUpperCase() + s.slice(1); }
/** A rule that is called by itself, by a caller, a flow or a script, outside its days: there is no other rule to go on with. */
export class NotInForceError extends AppError { constructor(message: string) { super('NOT_IN_FORCE', message, 409); } }
export function assertInForce(rule: { name?: string | null; definition?: any }) { const day = currentDay(); if (!inForce(rule.definition, day)) throw new NotInForceError(`${rule.name || 'This rule'} ${daysText(rule.definition, day)}`); }
