// The day a decision is made for: what "today", "days since" and the dates of a line are read by. In this order:
//   1. the day a simulation was asked to use, for everything the run reaches;
//   2. the case's own decision date, also for the products and rules a flow calls while it answers that case;
//   3. the data field the product names (settings.decisionDateField), then the fixed day of the product;
//   4. the day of the run this one is part of, else the day it was asked, else today in the time zone of the organization.
// A caller gets the approved settings of the product, the Studio the ones being worked on. A product that reads its day from a field gives
// no decision when that field is blank and the product has no fixed day, or when it holds no day: it never goes on with today.
import { prisma } from '../config/database.js';
import { AppError, ValidationError } from '../utils/errors.js';
import { getter } from '../services/expr.js';
import { dayOf, decisionDateIn, onDay, runDay, toDate, type RunDay } from '../services/table-eval.js';
import { memoryOf } from './fresh.js';
import { keptOf } from './product-live.js';
import { isServing } from './served.js';

export type DaySettings = { decisionDate?: any; decisionDateField?: string | null };
/** The field a product reads its day from does not say one. */
export class NoDecisionDateError extends AppError {
  /** the product that gave no decision, for the record of the call */ topicId?: string;
  constructor(message: string) { super('NO_DECISION_DATE', message, 422); }
}
const blank = (v: any) => v === undefined || v === null || (typeof v === 'string' && !v.trim());

/** The day the run, the case or the product names; null where none of them does. A field with a time in it is the day that is written. */
export function decisionDay(input: any, set: DaySettings, o: { day?: any; asOf?: Date } = {}): RunDay | null {
  const outer = runDay();
  if (o.day) return { asOf: toDate(o.day), by: 'forced' };
  if (outer?.by === 'forced') return outer;
  const named = decisionDateIn(input); const own = toDate(named); if (own) return { asOf: own, by: 'case' };
  if (outer?.by === 'case') return outer;
  const field = set.decisionDateField;
  if (field) {
    const v = getter(input)(field);
    if (!blank(v)) {
      const day = typeof v === 'object' && !(v instanceof Date) ? null : dayOf(v); if (day === null) throw new NoDecisionDateError(`"${field}" is not a date, and the decision date is read from it`);
      return { asOf: new Date(day), by: 'product' };
    }
    if (!set.decisionDate) throw new NoDecisionDateError(`"${field}" is missing, and the decision date is read from it`);
  }
  // a case that names a day nobody can read is decided today, not on the fixed day
  const fixed = named ? null : toDate(set.decisionDate); if (fixed) return { asOf: fixed, by: 'product' };
  return outer?.asOf ? outer : o.asOf ? { asOf: o.asOf, by: 'today' } : null;
}
/** The same, with today in the organization where nothing names a day: one run keeps one day, also over midnight. */
export const dayFor = async (projectId: string, input: any, set: DaySettings, o: { day?: any; asOf?: Date } = {}): Promise<RunDay> =>
  decisionDay(input, set, o) ?? { asOf: dayIn(await zoneOf(projectId)), by: 'today' };

/** Runs a rule with the day of the product it belongs to, unless it is part of a run that has a day. */
export async function onRuleDay<T>(rule: any, input: any, fn: () => Promise<T>): Promise<T> {
  if (runDay()) return fn();
  // a case that names its day needs nothing of the product
  const own = toDate(decisionDateIn(input));
  return onDay(own ? { asOf: own, by: 'case' } : await dayFor(rule.projectId, input, (rule.topicId && await settingsAt(rule)) || {}), fn);
}
/** A flow of a case that names its day hands that day on to what it calls, whatever it sends along. The flow of an API gets the parts of the
 *  call: the case is in its body, or in its query. */
export function onFlowDay<T>(input: any, fn: () => T): T {
  const call = input && typeof input === 'object' && ['params', 'query', 'body'].every(k => k in input);
  const own = runDay() ? null : toDate((call ? [input, input.body, input.query] : [input]).map(decisionDateIn).find(Boolean)); return own ? onDay({ asOf: own, by: 'case' }, fn) : fn();
}
/** What a caller gets of the settings is approved with the product: read again when its approved copy was written again. When they cannot be read
 *  there is no answer: without them the rule would go on with today. */
const approved = new Map<string, DaySettings | null>();
/** The cases of a list ask at the same moment: they share one read, and the next call reads again. */
const reading = new Map<string, Promise<DaySettings | null>>();
function settingsAt(rule: { topicId: string; projectId: string }): Promise<DaySettings | null> {
  const kept = memoryOf(reading); const key = `${isServing()} ${rule.projectId} ${rule.topicId}`; let v = kept.get(key);
  if (!v) kept.set(key, v = readSettings(rule).finally(() => { kept.delete(key); }));
  return v;
}
async function readSettings(rule: { topicId: string; projectId: string }): Promise<DaySettings | null> {
  const where = { id: rule.topicId, projectId: rule.projectId };
  const t = await prisma.topic.findFirst({ where, select: { settings: true, approvedVersion: true, updatedAt: true } }); if (!t) return null;
  const live: DaySettings | null = t.settings as any; if (!isServing() || !t.approvedVersion) return live;
  // without approval the live rows are what callers get, also when a copy is still there
  if (!(await (await import('../services/governance.service.js')).reviewRequired(rule.projectId))) return live;
  const key = `${rule.topicId}@${t.approvedVersion}@${+new Date(t.updatedAt)}`; let kept = approved.get(key);
  if (kept === undefined) {
    kept = (keptOf(await prisma.topic.findFirst({ where, select: { approved: true } }))?.settings as DaySettings | undefined) ?? null;
    if (approved.size > 5000) approved.clear();
    approved.set(key, kept);
  }
  return kept ?? live;
}

// ---------------------------------------------------------------- the time zone
/** An IANA name such as Europe/London; undefined = the zone of the server. */
export type Zone = string | undefined;
const zones = new Map<string, { at: number; v: Promise<Zone> }>(), lastZone = new Map<string, Zone>();
/** The time zone of the organization of a project (Organization settings), read once a minute. When it cannot be read, the one that was read last goes on. */
export async function zoneOf(projectId: string | undefined): Promise<Zone> {
  if (!projectId) return undefined;
  const kept = memoryOf(zones); const c = kept.get(projectId); if (c && Date.now() - c.at < 60_000) return c.v;
  const v = (async (): Promise<Zone> => { const p = await prisma.project.findUnique({ where: { id: projectId }, select: { workspace: { select: { settings: true } } } }); return (p?.workspace?.settings as any)?.timeZone || undefined; })()
    .then(zone => { lastZone.set(projectId, zone); return zone; }, () => { kept.delete(projectId); return lastZone.get(projectId); });
  kept.set(projectId, { at: Date.now(), v }); return v;
}
/** Organization settings were saved here; other copies of the server read them within a minute. */
export const forgetZones = () => { zones.clear(); lastZone.clear(); };
/** The setting as it is saved: '' clears it. */
export function cleanZone(v: any): string {
  const zone = String(v ?? '').trim(); if (!zone) return '';
  try { return new Intl.DateTimeFormat('en', { timeZone: zone }).resolvedOptions().timeZone; } catch { throw new ValidationError(`"${zone}" is not a time zone`); }
}
/** Costly to make, and asked for every row of a batch. */
const clocks = new Map<string, Intl.DateTimeFormat>();
function clockOf(zone: string): Intl.DateTimeFormat {
  let c = clocks.get(zone);
  if (!c) clocks.set(zone, c = new Intl.DateTimeFormat('en-US', { timeZone: zone, calendar: 'gregory', numberingSystem: 'latn', hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }));
  return c;
}
/** What the clock on the wall says there, as if it were UTC. */
function wall(zone: string, at: number): number {
  const p = Object.fromEntries(clockOf(zone).formatToParts(at).map(x => [x.type, Number(x.value)]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
}
/** The day of the calendar there, as midnight UTC, which is how the rules count days. */
export function dayIn(zone: Zone, at: Date = new Date()): Date {
  if (!zone || isNaN(+at)) return new Date(Date.UTC(at.getFullYear(), at.getMonth(), at.getDate()));
  return new Date(Math.floor(wall(zone, +at) / 86_400_000) * 86_400_000);
}
/** The moment a day (2025-03-01) begins there. */
export function startOf(day: string, zone: Zone): Date {
  if (!zone) return new Date(`${day}T00:00:00`);
  const t = Date.parse(`${day}T00:00:00Z`); const ahead = (at: number) => wall(zone, at) - at;
  return isNaN(t) ? new Date(NaN) : new Date(t - ahead(t - ahead(t)));
}

// ---------------------------------------------------------------- what is typed
/** The day somebody chose for a run, as 2025-11-26; null when none was. */
export function chosenDay(v: any): string | null {
  if (blank(v)) return null; const day = typeof v === 'object' ? null : dayOf(v);
  if (day === null) throw new ValidationError('Decision date is not a date'); return new Date(day).toISOString().slice(0, 10);
}
/** The settings of a product with the field its decision date is read from: a date or a text among the data fields of the project. '' takes it out. */
export async function withDateField(projectId: string, settings: any, asked: any): Promise<any> {
  const { decisionDateField: was, ...rest } = settings || {}; const path = String(asked ?? '').trim(); if (!path) return rest;
  if (path !== was) {
    const w = await prisma.vocabularyTerm.findFirst({ where: { projectId, path, deletedAt: null }, select: { type: true, aggregate: true } });
    if (!w || w.aggregate || path.includes('[]') || !['date', 'text'].includes(String(w.type || '').toLowerCase())) throw new ValidationError(`"${path}" is not a date or text field of this project`);
  }
  return { ...rest, decisionDateField: path };
}
