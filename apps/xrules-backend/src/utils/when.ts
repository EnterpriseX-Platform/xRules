// A time that somebody gives for something to happen: a planned go-live, the date of a change. With a zone (Z or +07:00) it is that
// moment. Without one it is the time on the clock of the organisation (DISPLAY_TZ, as utils/stamp.ts shows it) and never that of the
// server, which may be another; a date without a time is the start of that day.
import { ValidationError } from './errors.js';
import { localStamp } from './stamp.js';

const WHEN = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3})\d*)?)?\s*(Z|[+-]\d{2}:?\d{2})?)?$/i;

/** Null when nothing is given; a text that is no date and time is refused. */
export function parseWhen(v: unknown): Date | null {
  if (v instanceof Date && !isNaN(+v)) return v;
  const said = String(v ?? '').trim(); if (!said) return null;
  const refuse = (): never => { throw new ValidationError(`"${said.slice(0, 40)}" is not a date and time: give it like 2026-01-31T09:00, or with its zone like 2026-01-31T09:00+07:00`); };
  const m = WHEN.exec(said); if (!m) return refuse();
  const [, y, mo, d, h = '00', mi = '00', s = '00', part = '', zone] = m; const wall = `${y}-${mo}-${d}T${h}:${mi}:${s}`;
  const clock = Date.parse(`${wall}Z`);                                          // as if it were in UTC: also says whether that day exists
  if (isNaN(clock) || new Date(clock).toISOString().slice(0, 19) !== wall) return refuse();
  const ms = Number(part.padEnd(3, '0'));
  if (zone) return new Date(clock - (/^z$/i.test(zone) ? 0 : minutesOf(zone) * 60_000) + ms);
  // how far the clock of the organisation is from UTC at that moment; asked twice, for the days on which it changes
  const ahead = (t: number) => Date.parse(`${localStamp(new Date(t), true).replace(' ', 'T')}Z`) - t;
  return new Date(clock - ahead(clock - ahead(clock)) + ms);
}
const minutesOf = (zone: string) => { const n = Number(zone.slice(1, 3)) * 60 + Number(zone.slice(-2)); return zone[0] === '-' ? -n : n; };
