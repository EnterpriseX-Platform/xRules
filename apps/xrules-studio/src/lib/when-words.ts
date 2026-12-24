import { appLocale } from './locale';

const DAY = 86_400_000; const HOUR = 3_600_000; const MINUTE = 60_000;
const count = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'}`;
const span = (ms: number) => (ms >= DAY ? count(Math.floor(ms / DAY), 'day') : ms >= HOUR ? count(Math.floor(ms / HOUR), 'hour') : count(Math.max(1, Math.floor(ms / MINUTE)), 'minute'));
const day = (at: number) => new Date(at).toLocaleDateString(appLocale(), { day: 'numeric', month: 'short', year: 'numeric' });
/** A calendar day ("2027-03-15") in words: the same day wherever it is read. */
export const dayWord = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString(appLocale(), { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** "just now", "3 hours ago", and the date itself once it is more than 30 days back. Empty without a time. */
export function timeAgo(at?: string | null, now = Date.now()): string {
  const t = at ? +new Date(at) : NaN; if (Number.isNaN(t)) return '';
  const past = now - t;
  return past < MINUTE ? 'just now' : past < 30 * DAY ? `${span(past)} ago` : day(t);
}

export type Ending = { word: string; state: 'never' | 'over' | 'soon' | 'later' };
/** When something with an end date stops, and whether somebody has to act on it (over, or within `soonDays`). */
export function endingOf(at?: string | null, soonDays = 14, now = Date.now()): Ending {
  const t = at ? +new Date(at) : NaN; if (Number.isNaN(t)) return { word: 'Never', state: 'never' };
  const left = t - now;
  if (left <= 0) return { word: `Ended ${timeAgo(at, now)}`, state: 'over' };
  return left < soonDays * DAY ? { word: `Ends in ${span(left)}`, state: 'soon' } : { word: day(t), state: 'later' };
}
