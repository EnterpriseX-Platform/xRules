/**
 * Date-time text for names people read (release names, review titles), in the organisation's time zone
 * (DISPLAY_TZ, default Asia/Bangkok) so a name matches the times the screens show. Format: YYYY-MM-DD HH:mm[:ss].
 */
export function localStamp(d: Date = new Date(), withSeconds = false): string {
  const tz = process.env.DISPLAY_TZ || 'Asia/Bangkok';
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(d).map(x => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}${withSeconds ? `:${p.second}` : ''}`;
}
