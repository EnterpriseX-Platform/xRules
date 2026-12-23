'use client';
import { appLocale } from '@/lib/locale';
import { useState } from 'react';
import { useParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { api } from '@/lib/api';
import { DIRECT, directHref } from '@/lib/monitor';
import { PageHead, Table, Td, Tag, Panel, pct, fmtTime } from '@/components/pipeline/ui';
import { Empty } from '@/components/ui/frame';
import { Dropdown } from '@/components/pipeline/Dropdown';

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
const NUMBERS = ['Calls', 'Errors', 'p50 ms', 'p95 ms', 'p99 ms'].map(right);
/** The cells that say how it went, the same for an operation and for what is called directly. */
const Numbers = ({ o }: { o: any }) => (<>
  <Td className="text-right">{o.calls.toLocaleString()}</Td>
  <Td className="text-right">{o.errors ? <Tag tone={pct(o.errors, o.calls) > 5 ? 'red' : 'orange'}>{pct(o.errors, o.calls)}%</Tag> : <span className="text-[#525252]">0</span>}</Td>
  <Td className="text-right">{ms(o.p50)}</Td><Td className="text-right">{ms(o.p95)}</Td><Td className="text-right">{ms(o.p99)}</Td>
</>);

export default function TrafficPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const [hours, setHours] = useState('24');
  const { data: old } = useQuery({ queryKey: ['legacy-callers'], queryFn: () => api.get<any[]>('/platform/monitor/legacy-callers'), refetchInterval: 60000 });
  const { data: t } = useQuery({ queryKey: ['traffic', projectId, hours], queryFn: () => api.get<any>(`/platform/monitor/traffic?project_id=${projectId}&hours=${hours}`), refetchInterval: 30000 });
  return (
    <div className="page-pad">
      <PageHead title="API traffic"
        actions={<div className="w-44"><Dropdown value={hours} onChange={setHours} options={[{ value: '1', label: '1 hour' }, { value: '24', label: '24 hours' }, { value: '168', label: '7 days' }, { value: '720', label: '30 days' }]} /></div>} />
      {t && <>
        <Panel title="Calls per hour" className="mb-4">{t.series.length ? <Bars series={t.series} hours={Number(hours)} /> : <Empty>No calls yet</Empty>}
          <div className="mt-2 text-[12px] text-[#525252]"><span className="inline-block w-3 h-3 bg-[#0f62fe] mr-1 align-middle" />Succeeded <span className="inline-block w-3 h-3 bg-[#da1e28] mx-1 align-middle" />Errors</div></Panel>
        {(t.operations.length > 0 || !t.direct?.length) && <Table head={['Operation', ...NUMBERS]}>
          {t.operations.map((o: any) => (
            <tr key={o.id}><Td><span className="font-mono text-[13px]"><b>{o.method}</b> /{o.tenant}/v{o.version}/decisions{o.basePath === 'decisions' ? '' : `/${o.basePath}`}</span><div className="text-[12px] text-[#525252]">{o.spec}</div></Td>
              <Numbers o={o} /></tr>
          ))}
        </Table>}
        {t.direct?.length > 0 && <>
          <h2 className="text-[16px] mt-6 mb-2">Called directly</h2>
          <Table head={['Product, rule or flow', ...NUMBERS]}>
            {t.direct.map((o: any) => (
              <tr key={`${o.kind}${o.id}`}><Td>{o.name ? <Link href={directHref(o)} className="text-[#0f62fe] hover:underline">{o.name}</Link> : 'Deleted'}<div className="text-[12px] text-[#525252]">{DIRECT[o.kind]?.word || o.kind}</div></Td><Numbers o={o} /></tr>
            ))}
          </Table>
        </>}
        <h2 className="text-[16px] mt-6 mb-2">By calling system</h2>
        <Table head={['Key', 'System', right('Calls'), right('Errors')]}>
          {t.keys.map((k: any) => <tr key={k.id}><Td>{k.name} <span className="font-mono text-[12px] text-[#525252]">{k.prefix}</span></Td><Td>{k.systemName || '—'}</Td><Td className="text-right">{k.calls.toLocaleString()}</Td><Td className="text-right">{k.errors}</Td></tr>)}
        </Table>
        <h2 className="text-[16px] mt-6 mb-2">Old addresses still in use</h2>
        <Table head={['Old address', 'New address', 'Key', right('Calls'), 'Last call']}>
          {(old || []).map((c: any, i: number) => <tr key={i}><Td mono>{c.oldPath}</Td><Td mono>{c.newPath || '—'}</Td><Td mono>{c.key || c.ip}</Td><Td className="text-right">{c.count.toLocaleString()}</Td><Td>{fmtTime(c.lastAt)}</Td></tr>)}
        </Table>
      </>}
    </div>
  );
}
