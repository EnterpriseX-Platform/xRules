'use client';
// A schedule in words: every day / every week on a day / every month on a date, at a time. Writes a cron string;
// the cron text itself is shown only in the developer view.
import { useEffect, useState } from 'react';
import { Select } from '@/components/ui/Select';
import { useDevMode } from '@/lib/devmode';

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
type S = { every: 'day' | 'week' | 'month'; weekday: number; date: number; time: string };

export function fromCron(cron: string): S | null {
  const f = (cron || '').trim().split(/\s+/);
  if (f.length !== 5 || !/^\d+$/.test(f[0]) || !/^\d+$/.test(f[1]) || f[3] !== '*') return null;
  const time = `${f[1].padStart(2, '0')}:${f[0].padStart(2, '0')}`;
  if (f[2] === '*' && f[4] === '*') return { every: 'day', weekday: 1, date: 1, time };
  if (f[2] === '*' && /^[0-6]$/.test(f[4])) return { every: 'week', weekday: +f[4], date: 1, time };
  if (/^\d+$/.test(f[2]) && f[4] === '*') return { every: 'month', weekday: 1, date: +f[2], time };
  return null;
}
export function toCron(s: S): string | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(s.time.trim()); if (!m || +m[1] > 23 || +m[2] > 59) return null;
  const [h, mi] = [+m[1], +m[2]];
  return s.every === 'day' ? `${mi} ${h} * * *` : s.every === 'week' ? `${mi} ${h} * * ${s.weekday}` : `${mi} ${h} ${s.date} * *`;
}

export function SchedulePicker({ value, onChange }: { value: string; onChange: (cron: string) => void }) {
  const [dev] = useDevMode();
  const [s, setS] = useState<S>(() => fromCron(value) || { every: 'day', weekday: 1, date: 1, time: '23:00' });
  const [bad, setBad] = useState(false);
  useEffect(() => { const p = fromCron(value); if (p) setS(p); }, [value]);
  const put = (n: S) => { setS(n); const c = toCron(n); setBad(!c); if (c) onChange(c); };
  const box = 'w-full h-10 px-3 bg-[#f4f4f4] border-b border-[#8d8d8d] text-[14px] outline-none focus:outline focus:outline-2 focus:outline-[#0f62fe]';
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-3 gap-3">
        <div><label htmlFor="sch-every" className="block text-[12px] text-[#525252] mb-1.5">Repeat</label>
          <Select id="sch-every" className={box} value={s.every} onChange={(e: any) => put({ ...s, every: e.target.value })}>
            <option value="day">Every day</option><option value="week">Every week</option><option value="month">Every month</option>
          </Select></div>
        {s.every === 'week' && <div><label htmlFor="sch-wd" className="block text-[12px] text-[#525252] mb-1.5">On</label>
          <Select id="sch-wd" className={box} value={String(s.weekday)} onChange={(e: any) => put({ ...s, weekday: +e.target.value })}>
            {DAYS.map((d, i) => <option key={d} value={String(i)}>{d}</option>)}
          </Select></div>}
        {s.every === 'month' && <div><label htmlFor="sch-date" className="block text-[12px] text-[#525252] mb-1.5">On day</label>
          <Select id="sch-date" className={box} value={String(s.date)} onChange={(e: any) => put({ ...s, date: +e.target.value })}>
            {Array.from({ length: 28 }, (_, i) => <option key={i} value={String(i + 1)}>{i + 1}</option>)}
          </Select></div>}
        <div><label htmlFor="sch-time" className="block text-[12px] text-[#525252] mb-1.5">At</label>
          <input id="sch-time" className={`${box} ${bad ? 'border-[#da1e28]' : ''}`} value={s.time} aria-invalid={bad || undefined} onChange={e => put({ ...s, time: e.target.value })} placeholder="23:00" /></div>
      </div>
      {bad && <div className="text-[12px] text-[#da1e28]">Time as hours:minutes, for example 23:00</div>}
      {dev && <div><label htmlFor="sch-cron" className="block text-[12px] text-[#525252] mb-1.5">Cron</label>
        <input id="sch-cron" className={`${box} font-mono text-[13px]`} value={value} onChange={e => onChange(e.target.value)} /></div>}
    </div>
  );
}
