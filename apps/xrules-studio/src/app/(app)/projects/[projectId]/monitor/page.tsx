'use client';
// Monitor overview: what needs attention now, in one table: alerts, failed calls, slow APIs, old data, connections that are down.
// Each line says what it is in words (names, not paths) and opens the page that deals with it. The other pages are in the menu.
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { api, projectsApi } from '@/lib/api';
import { apiErrorRows } from '@/lib/monitor';
import { pageBase } from '@/lib/project-switch';
import { Notice, PageHead, Table, Tag, Td, fmtTime } from '@/components/pipeline/ui';
import { Empty } from '@/components/ui/frame';

const n = (v: any) => Number(v || 0).toLocaleString('en-US');

export default function MonitorOverview() {
  const { projectId } = useParams<{ projectId: string }>();
  const { data: o, error } = useQuery({ queryKey: ['mon-ov', projectId], queryFn: () => api.get<any>(`/platform/monitor/overview?project_id=${projectId}`), refetchInterval: 15000 });
  // the failed calls come with the feed of My work (the last 7 days)
  const { data: home } = useQuery({ queryKey: ['home'], queryFn: () => api.get<any>('/platform/home'), refetchInterval: 60_000 });
  const { data: projects = [] } = useQuery({ queryKey: ['projects'], queryFn: projectsApi.list });
  const all = projectId.startsWith('_'); const base = `${pageBase(projectId)}/monitor`;
  const nameOf = (id: string) => (projects as any[]).find(p => p.id === id)?.name;
  if (!o) return <div className="page-pad"><PageHead title="Overview" />{error && <Notice kind="error">{(error as Error).message}</Notice>}</div>;
  const diff = o.callsYesterday ? Math.round(((o.callsToday - o.callsYesterday) / o.callsYesterday) * 100) : null;
  const errors = apiErrorRows(home?.apiErrors || [], projectId);
  const items: { key: string; what: string; title: string; sub: string; href: string; bad?: boolean }[] = [
    ...o.alerts.map((a: any) => ({ key: `a${a.id}`, what: 'Alert', title: a.rule, sub: `${a.message} · since ${fmtTime(a.startedAt)}`, href: a.href || `${base}/alerts`, bad: true })),
    ...errors.map(e => ({ key: `e${e.kind}${e.targetId}`, what: 'Failed calls', title: e.name || (e.kind === 'rule' ? 'Rule' : e.kind === 'product' ? 'Product' : 'Flow'), href: `/p/${e.projectId}/${e.kind === 'rule' ? 'rules' : e.kind === 'product' ? 'topics' : 'flows'}/${e.targetId}`, bad: true,
      sub: [e.n > 1 && `${e.n} of the latest failures`, e.error || 'No message', fmtTime(e.at), all && nameOf(e.projectId)].filter(Boolean).join(' · ') })),
    ...o.slowOrFailing.map((x: any) => ({ key: `s${x.id}`, what: 'API', title: x.summary || x.name || x.spec || 'REST API', sub: `${n(x.errors)} errors in ${n(x.calls)} calls · 95% answered within ${n(Math.round(x.p95 || 0))} ms`, href: `${base}/traffic`, bad: x.calls && x.errors / x.calls > 0.05 })),
    ...o.connectionsDown.map((c: any) => ({ key: `c${c.id}`, what: 'Connection', title: c.name || c.slug, sub: c.lastTest?.error || 'Cannot be reached', href: all ? '/connections' : `/p/${projectId}/connections`, bad: true })),
    ...o.staleData.map((d: any) => ({ key: `d${d.id}`, what: 'Data set', title: d.name || d.slug, sub: `Updated ${Number(d.ageHours) >= 48 ? `${Math.round(d.ageHours / 24)} days` : `${Math.round(d.ageHours)} hours`} ago${d.lastStatus ? ` · latest run ${String(d.lastStatus).toLowerCase()}` : ''}`, href: `${base}/data-health` })),
  ];
  return (
    <div className="page-pad">
      <PageHead title="Overview" />
      <div className="text-[14px] text-[#161616] mb-4 tabular-nums">
        {n(o.callsToday)} REST API calls in the last 24 hours{diff !== null && <span className="text-[#525252]"> · {diff >= 0 ? '+' : ''}{diff}% on the day before</span>}
        {o.bulkRunning ? <span className="text-[#525252]"> · {o.bulkRunning} bulk run{o.bulkRunning === 1 ? '' : 's'} in progress</span> : null}
      </div>
      <h2 className="text-[16px] text-[#161616] mb-2">Needs attention{items.length ? ` (${items.length})` : ''}</h2>
      <Table head={[{ label: 'What', width: '150px' }, { label: 'Item', width: '34%' }, 'Details']} empty={items.length ? null : <Empty>Nothing needs attention right now</Empty>}>
        {items.map(i => (
          <tr key={i.key}>
            <Td><Tag tone={i.bad ? 'red' : 'orange'}>{i.what}</Tag></Td>
            <Td className="!whitespace-normal py-2"><Link href={i.href} title={i.title} className="line-clamp-2 text-[#0f62fe]">{i.title}</Link></Td>
            <Td className="!whitespace-normal py-2 text-[#525252]"><span className="line-clamp-2 break-words" title={i.sub}>{i.sub}</span></Td>
          </tr>))}
      </Table>
    </div>
  );
}
