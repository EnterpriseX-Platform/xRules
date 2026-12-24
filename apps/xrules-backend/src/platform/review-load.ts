// Manual review: how many decisions are left to a person, as a share and beside what the people can take a day. It only counts the
// outcomes that monitoring and simulations keep anyway; it changes no decision.
import { prisma } from '../config/database.js';
import { localStamp } from '../utils/stamp.js';
import { REVIEW } from './limits-run.js';

export interface ReviewSetting { /** the outcomes a person looks at; none chosen = the usual words */ outcomes: string[]; /** cases the people can take a day */ capacity: number | null; /** live decisions a day, lately */ perDay: number | null }
const HOUR = 3600_000; const word = (v: unknown) => String(v ?? '').trim().toLowerCase();

export const isReview = (outcome: string, chosen: string[]) => (chosen.length ? chosen.map(word) : REVIEW).includes(word(outcome));
export const reviewCount = (outcomes: Record<string, number> | null | undefined, chosen: string[]) => Object.entries(outcomes || {}).reduce((s, [k, v]) => s + (isReview(k, chosen) ? v : 0), 0);
/** Of `n` decisions: those for a person, and what that is on a usual day. `over`: how many more than the people can take that day. */
export function reviewOf(outcomes: Record<string, number> | null | undefined, n: number, set: ReviewSetting) {
  const cases = reviewCount(outcomes, set.outcomes), share = n ? cases / n : null; const perDay = share !== null && set.perDay ? Math.round(share * set.perDay) : null;
  return { cases, share, perDay, over: perDay !== null && set.capacity ? Math.max(0, perDay - set.capacity) : null };
}

/** The day of a moment on the clock of the organization, as 2026-01-31. */
export const dayIn = (at: Date) => localStamp(at).slice(0, 10);
/** The first hour of the day `now` is in. Counts are kept by the hour, so this is a whole hour also where the clock is half an hour off. */
export function dayStart(now = new Date()): Date {
  const today = dayIn(now); let t = Math.floor(now.getTime() / HOUR) * HOUR;
  for (let i = 0; i < 26 && dayIn(new Date(t - HOUR)) === today; i++) t -= HOUR;
  return new Date(t);
}
type Hour = { hour: Date | string; n: number; outcomes?: any };
/** Hours added up by day, the first day first. */
export function byDay(rows: Hour[], chosen: string[]): { day: string; n: number; cases: number }[] {
  const days = new Map<string, { day: string; n: number; cases: number }>();
  for (const r of rows) { const day = dayIn(new Date(r.hour)); const d = days.get(day) || { day, n: 0, cases: 0 }; d.n += r.n; d.cases += reviewCount(r.outcomes, chosen); days.set(day, d); }
  return [...days.values()].sort((a, b) => (a.day < b.day ? -1 : 1));
}
/** What a simulation keeps when it starts: the setting of the product, and its live decisions a day over the last 30 days that are over and had any. */
export async function reviewSetting(topicId: string, now = new Date()): Promise<ReviewSetting> {
  const p = await prisma.decisionMonitorProfile.findUnique({ where: { topicId }, select: { reviewOutcomes: true, reviewCapacity: true } });
  const rows = await prisma.decisionRollup.findMany({ where: { topicId, hour: { gte: new Date(now.getTime() - 30 * 24 * HOUR), lt: dayStart(now) } }, select: { hour: true, n: true } });
  const days = byDay(rows, []).filter(d => d.n > 0);
  return { outcomes: p?.reviewOutcomes || [], capacity: p?.reviewCapacity ?? null, perDay: days.length ? Math.round(days.reduce((s, d) => s + d.n, 0) / days.length) : null };
}
