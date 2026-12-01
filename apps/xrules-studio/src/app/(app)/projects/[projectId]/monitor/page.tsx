'use client';
// Monitor overview: what needs attention now, one list. Counts sit on one line; each item says what it is in words
// (API and data set names, not paths) and links to the page that deals with it.
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { PageHead, fmtTime } from '@/components/pipeline/ui';

const n = (v: any) => Number(v || 0).toLocaleString('en-US');

export default function MonitorOverview() {
  const { projectId } = useParams<{ projectId: string }>();
  const { data: o } = useQuery({ queryKey: ['mon-ov', projectId], queryFn: () => api.get<any>(`/platform/monitor/overview?project_id=${projectId}`), refetchInterval: 15000 });
  const base = `/p/${projectId}/monitor`;
  if (!o) return <div className="page-pad" />;
  const diff = o.callsYesterday ? Math.round(((o.callsToday - o.callsYesterday) / o.callsYesterday) * 100) : null;
  const items: { key: string; what: string; title: string; sub: string; href: string; bad?: boolean }[] = [
    ...o.alerts.map((a: any) => ({ key: `a${a.id}`, what: 'Alert', title: a.rule, sub: `${a.message} · since ${fmtTime(a.startedAt)}`, href: a.href || `${base}/alerts`, bad: true })),
    ...o.slowOrFailing.map((x: any) => ({ key: `s${x.id}`, what: 'API', title: x.summary || x.name || x.spec || 'REST API', sub: `${n(x.errors)} errors in ${n(x.calls)} calls · 95% answered within ${n(Math.round(x.p95 || 0))} ms`, href: `${base}/traffic`, bad: x.calls && x.errors / x.calls > 0.05 })),
    ...o.staleData.map((d: any) => ({ key: `d${d.id}`, what: 'Data set', title: d.name || d.slug, sub: `Updated ${Number(d.ageHours) >= 48 ? `${Math.round(d.ageHours / 24)} days` : `${Math.round(d.ageHours)} hours`} ago${d.lastStatus ? ` · latest run ${String(d.lastStatus).toLowerCase()}` : ''}`, href: `${base}/data-health` })),
    ...o.connectionsDown.map((c: any) => ({ key: `c${c.id}`, what: 'Connection', title: c.name || c.slug, sub: c.lastTest?.error || 'Cannot be reached', href: `/p/${projectId}/connections`, bad: true })),
  ];
  return (
    <div className="page-pad max-w-[1100px]">
      <PageHead title="Overview" />
      <div className="text-[14px] text-[#161616] mb-6 tabular-nums">
        {n(o.callsToday)} REST API calls in the last 24 hours{diff !== null && <span className="text-[#525252]"> · {diff >= 0 ? '+' : ''}{diff}% on the day before</span>}
        {o.bulkRunning ? <span className="text-[#525252]"> · {o.bulkRunning} bulk run{o.bulkRunning === 1 ? '' : 's'} in progress</span> : null}
      </div>
      <h2 className="text-[16px] text-[#161616] mb-2">Needs attention · {items.length}</h2>
      <div className="bg-white border border-[#e0e0e0]">
        <div className="grid grid-cols-[110px_minmax(0,1fr)] px-4 h-10 items-center text-[12px] font-semibold text-[#525252] bg-[#e0e0e0]"><span>What</span><span>Item</span></div>
        {items.map(i => (
          <Link key={i.key} href={i.href} className="grid grid-cols-[110px_minmax(0,1fr)] px-4 py-2.5 border-t border-[#e0e0e0] hover:bg-[#f4f4f4] hover:no-underline">
            <span className="text-[14px] text-[#525252]">{i.what}</span>
            <span className="min-w-0"><span className={`block text-[14px] ${i.bad ? 'text-[#da1e28]' : 'text-[#161616]'}`}>{i.title}</span><span className="block text-[13px] text-[#525252] truncate">{i.sub}</span></span>
          </Link>))}
        {!items.length && <div className="px-4 py-6 text-[14px] text-[#525252] border-t border-[#e0e0e0]">Nothing needs attention right now</div>}
      </div>
      <h2 className="text-[16px] text-[#161616] mt-8 mb-2">Details</h2>
      <div className="grid grid-cols-2 md:grid-cols-4 bg-white border border-[#e0e0e0] text-[14px]">
        {[['traffic', 'API traffic'], ['decisions', 'Decisions'], ['data-health', 'Data health'], ['alerts', 'Alerts']].map(([k, l]) => (
          <Link key={k} href={`${base}/${k}`} className="h-12 px-4 flex items-center justify-between border-r border-b md:border-b-0 border-[#e0e0e0] last:border-r-0 text-[#0f62fe] hover:bg-[#f4f4f4] hover:no-underline">{l}<span aria-hidden>→</span></Link>))}
      </div>
    </div>
  );
}
