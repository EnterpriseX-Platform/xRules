'use client';
// API traffic: calls and errors over time, then who answered them (published addresses, then what is called directly), the
// one that fails most first. Who calls, and old addresses that are still in use, follow.
import { appLocale } from '@/lib/locale';
import { useState } from 'react';
import { useParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { api } from '@/lib/api';
import { DIRECT, directHref } from '@/lib/monitor';
import { Notice, PageHead, Table, Td, Panel, pct, fmtTime } from '@/components/pipeline/ui';
import { Empty } from '@/components/ui/frame';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { callsLine, callTotals, money } from '@/components/pipeline/OutsideCalls';

function buckets(series: any[], hours: number) {
  const step = (hours > 168 ? 24 : 1) * 3_600_000;
  const end = Math.floor(Date.now() / step) * step;
  const start = end - (Math.ceil(hours * 3_600_000 / step) - 1) * step;
  const map = new Map<number, any>();
  for (const s of series) {
    const k = Math.floor(new Date(s.t).getTime() / step) * step;
    const b = map.get(k) ?? { t: k, calls: 0, errors: 0, p95: 0 };
    b.calls += s.calls; b.errors += s.errors; b.p95 = Math.max(b.p95, s.p95 || 0);
    map.set(k, b);
  }
  const out = [];
  for (let t = start; t <= end; t += step) out.push(map.get(t) ?? { t, calls: 0, errors: 0, p95: 0 });
  return out;
}
const tick = (t: number, hours: number) => new Date(t).toLocaleString(appLocale(), hours > 24 ? { day: 'numeric', month: 'short' } : { hour: '2-digit', minute: '2-digit' });
function Bars({ series: raw, hours }: { series: any[]; hours: number }) {
  const series = buckets(raw, hours);
  const max = Math.max(1, ...series.map(s => s.calls));
  return (
    <div>
    <div className="flex items-end gap-[2px] h-32 border-b border-[#e0e0e0]">
      {series.map((s, i) => (
        <div key={i} className="flex-1 h-full flex flex-col justify-end" title={`${new Date(s.t).toLocaleString(appLocale())} · ${s.calls} calls · ${s.errors} errors · p95 ${Math.round(s.p95 || 0)} ms`}>
          <div className="bg-[#da1e28]" style={{ height: `${(s.errors / max) * 100}%` }} />
          <div className="bg-[#0f62fe]" style={{ height: `${((s.calls - s.errors) / max) * 100}%` }} />
        </div>
      ))}
    </div>
    <div className="flex justify-between text-[12px] text-[#525252] mt-1 tabular-nums">
      <span>{tick(series[0].t, hours)}</span><span>{tick(series[Math.floor(series.length / 2)].t, hours)}</span><span>{tick(series[series.length - 1].t, hours)}</span>
    </div>
    </div>
  );
}

const right = (label: string) => ({ label, right: true });
const ms = (v: number | null) => (v != null ? Math.round(v) : '—');
const NUMBERS = [{ ...right('Calls'), width: '110px' }, { ...right('Errors'), width: '130px' }, { ...right('95% within'), width: '190px' }];
const cell = '!whitespace-normal break-words py-2 leading-5'; const small = 'text-[12.5px] leading-[18px] text-[#525252]';
/** What fails most first, then what is called most. */
const worst = (rows: any[]) => [...rows].sort((a, b) => pct(b.errors, b.calls) - pct(a.errors, a.calls) || b.calls - a.calls);
/** The cells that say how it went, the same for an operation and for what is called directly. */
const Numbers = ({ o }: { o: any }) => (<>
  <Td className="text-right">{o.calls.toLocaleString()}</Td>
  <Td className="text-right">{o.errors ? <span className={pct(o.errors, o.calls) > 5 ? 'text-[#da1e28]' : ''}>{o.errors.toLocaleString()} ({pct(o.errors, o.calls)}%)</span> : 0}</Td>
  <Td className="text-right py-2 leading-5">{o.p95 != null ? <>{ms(o.p95)} ms<div className={small}>half {ms(o.p50)}, 99% {ms(o.p99)} ms</div></> : '—'}</Td>
</>);

export default function TrafficPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const [hours, setHours] = useState('24');
  const { data: old } = useQuery({ queryKey: ['legacy-callers'], queryFn: () => api.get<any[]>('/platform/monitor/legacy-callers'), refetchInterval: 60000 });
  const { data: t, error } = useQuery({ queryKey: ['traffic', projectId, hours], queryFn: () => api.get<any>(`/platform/monitor/traffic?project_id=${projectId}&hours=${hours}`), refetchInterval: 30000, placeholderData: (p: any) => p });
  return (
    <div className="page-pad">
      <PageHead title="API traffic"
        actions={<div className="w-44"><label htmlFor="tr-hours" className="sr-only">Period</label><Dropdown id="tr-hours" value={hours} onChange={setHours} options={[{ value: '1', label: 'Last hour' }, { value: '24', label: 'Last 24 hours' }, { value: '168', label: 'Last 7 days' }, { value: '720', label: 'Last 30 days' }]} /></div>} />
      {error && <div className="mb-4"><Notice kind="error">{(error as Error).message}</Notice></div>}
      {!t && !error && <div className="h-64 bg-white" aria-busy="true" />}
      {t && <>
        <Panel title={<h2>{t.hours > 168 ? 'Calls per day' : 'Calls per hour'}</h2>} className="mb-4">{t.series.length ? <Bars series={t.series} hours={t.hours} /> : <Empty>No calls in this period</Empty>}
          <div className="mt-2 text-[12px] text-[#525252]"><span className="inline-block w-3 h-3 bg-[#0f62fe] mr-1 align-middle" />Succeeded <span className="inline-block w-3 h-3 bg-[#da1e28] mx-1 align-middle" />Errors</div></Panel>
        {t.operations.length > 0 && <h2 className="text-[16px] mt-6 mb-2">Published APIs</h2>}
        {(t.operations.length > 0 || !t.direct?.length) && <Table head={['API', ...NUMBERS]} empty={t.operations.length ? null : <Empty>No published API in this project yet</Empty>}>
          {worst(t.operations).map((o: any) => (
            <tr key={o.id}><Td className={cell}>{o.spec}<div className={`${small} font-mono break-all`}>{o.method} /{o.tenant}/v{o.version}/decisions{o.basePath === 'decisions' ? '' : `/${o.basePath}`}</div></Td>
              <Numbers o={o} /></tr>
          ))}
        </Table>}
        {t.direct?.length > 0 && <>
          <h2 className="text-[16px] mt-6 mb-2">Called directly</h2>
          <Table head={['Product, rule or flow', ...NUMBERS]}>
            {worst(t.direct).map((o: any) => (
              <tr key={`${o.kind}${o.id}`}><Td className={cell}>{o.name ? <Link href={directHref(o)} className="text-[#0f62fe] hover:underline">{o.name}</Link> : 'Deleted'}<div className={small}>{DIRECT[o.kind]?.word || o.kind}</div></Td><Numbers o={o} /></tr>
            ))}
          </Table>
        </>}
        {t.outside?.length > 0 && <Panel title={<h2>Outside calls</h2>} className="mt-6">
          {callTotals(t.outside).map(c => <div key={c.currency || '-'} className="mb-3 text-[14px] tabular-nums">{callsLine(c)}</div>)}
          <Table search={false} head={['API', right('Made'), right('Avoided'), right('Reused'), right('Cost'), right('Saved')]}>
            {t.outside.map((o: any) => (
              <tr key={`${o.kind}${o.id}${o.currency}`}>
                <Td className={cell}>{o.kind === 'operation' ? <>{o.spec}<div className={`${small} font-mono break-all`}>{o.method} /{o.tenant}/v{o.version}/decisions{o.basePath === 'decisions' ? '' : `/${o.basePath}`}</div></>
                  : <>{o.name ? <Link href={directHref(o)} className="text-[#0f62fe] hover:underline">{o.name}</Link> : 'Deleted'}<div className={small}>{DIRECT[o.kind]?.word || o.kind}</div></>}</Td>
                <Td className="text-right">{o.made.toLocaleString(appLocale())}</Td><Td className="text-right">{o.avoided.toLocaleString(appLocale())}</Td><Td className="text-right">{o.reused.toLocaleString(appLocale())}</Td>
                <Td className="text-right">{money(o.cost, o.currency)}</Td><Td className="text-right">{money(o.saved, o.currency)}</Td>
              </tr>
            ))}
          </Table>
        </Panel>}
        {t.keys.length > 0 && <>
          <h2 className="text-[16px] mt-6 mb-2">Who calls</h2>
          <Table head={['System', { ...right('Calls'), width: '110px' }, { ...right('Errors'), width: '130px' }]}>
            {t.keys.map((k: any) => <tr key={k.id}><Td className={cell}>{k.systemName || k.name}<div className={small}>{k.systemName && `${k.name} · `}<span className="font-mono">{k.prefix}</span></div></Td><Td className="text-right">{k.calls.toLocaleString()}</Td><Td className="text-right">{k.errors.toLocaleString()}</Td></tr>)}
          </Table>
        </>}
        {!!old?.length && <>
          <h2 className="text-[16px] mt-6 mb-2">Old addresses still in use</h2>
          <Table head={['Old address', { label: 'Caller', width: '24%' }, { ...right('Calls'), width: '110px' }, { label: 'Last call', width: '180px' }]}>
            {old.map((c: any, i: number) => <tr key={i}><Td className={`${cell} font-mono text-[13px]`}>{c.oldPath}{c.newPath && <div className={small}>now {c.newPath}</div>}</Td><Td className={`${cell} font-mono text-[13px]`}>{c.key || c.ip}</Td><Td className="text-right">{c.count.toLocaleString()}</Td><Td>{fmtTime(c.lastAt)}</Td></tr>)}
          </Table>
        </>}
      </>}
    </div>
  );
}
