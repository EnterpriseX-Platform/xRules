'use client';
// Monitor overview: what needs attention now, worst first: alerts nobody has, connections that are down, failing calls, slow
// APIs, old data. Each row says what is wrong in words (names, not paths), since when, and what to do next. How much was
// called stands under it.
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { api, projectsApi } from '@/lib/api';
import { apiErrorRows, directHref, type AlertEvent } from '@/lib/monitor';
import { pageBase } from '@/lib/project-switch';
import { Notice, PageHead, Table, Tag, Td, fmtTime } from '@/components/pipeline/ui';
import { Empty } from '@/components/ui/frame';

const n = (v: any) => Number(v || 0).toLocaleString('en-US');
const many = (v: number, one: string) => `${n(v)} ${one}${v === 1 ? '' : 's'}`;
interface Item { key: string; rank: number; name: string; /** the thing itself, when it has a page of its own */ open?: string; about: string; state: string; bad?: boolean; since?: string | null; who?: string; next: string; href: string }
const PAGE: Record<string, [word: string, path: string]> = { rule: ['Rule', 'rules'], product: ['Product', 'topics'] };

export default function MonitorOverview() {
  const { projectId } = useParams<{ projectId: string }>();
  const { data: o, error } = useQuery({ queryKey: ['mon-ov', projectId], queryFn: () => api.get<any>(`/platform/monitor/overview?project_id=${projectId}`), refetchInterval: 15000 });
  // the failed calls come with the feed of My work (the last 7 days)
  const { data: home } = useQuery({ queryKey: ['home'], queryFn: () => api.get<any>('/platform/home'), refetchInterval: 60_000 });
  // who has an alert is known by the Alerts page only
  const { data: alerts } = useQuery({ queryKey: ['alerts', projectId], queryFn: () => api.get<any>(`/platform/alerts?project_id=${projectId}`), refetchInterval: 30000 });
  const { data: projects = [] } = useQuery({ queryKey: ['projects'], queryFn: projectsApi.list });
  const all = projectId.startsWith('_'); const base = `${pageBase(projectId)}/monitor`;
  const nameOf = (id: string) => (projects as any[]).find(p => p.id === id)?.name;
  if (!o) return <div className="page-pad"><PageHead title="Overview" />{error ? <Notice kind="error">{(error as Error).message}</Notice> : <div className="h-64 bg-white" aria-busy="true" />}</div>;
  const diff = o.callsYesterday ? Math.round(((o.callsToday - o.callsYesterday) / o.callsYesterday) * 100) : null;
  const events = new Map(((alerts?.events || []) as AlertEvent[]).map(e => [e.id, e]));
  const age = (h: number) => (h >= 48 ? `${Math.round(h / 24)} days` : `${Math.round(h)} hours`);
  const items: Item[] = [
    ...(o.alerts as any[]).map((a): Item => { const e = events.get(a.id); return { key: `a${a.id}`, rank: e?.ackBy ? 4 : 0, name: a.rule, open: a.href || undefined, about: a.message, state: 'Alert', bad: true, since: a.startedAt,
      who: e && (e.ackBy ? `${e.ackBy} has it` : 'Nobody has it yet'), next: 'Open alerts', href: `${base}/alerts` }; }),
    ...(o.connectionsDown as any[]).map((c): Item => ({ key: `c${c.id}`, rank: 1, name: c.name || c.slug, about: `Connection · ${c.lastTest?.error || 'cannot be reached'}`, state: 'Down', bad: true, since: c.lastTest?.at, next: 'Open connections', href: all ? '/connections' : `/p/${projectId}/connections` })),
    ...(o.slowOrFailing as any[]).map((x): Item => { const failing = x.calls > 0 && x.errors / x.calls > 0.05; return { key: `s${x.id}`, rank: failing ? 2 : 5, name: x.name || x.spec || 'REST API', open: x.kind && x.name && x.projectId ? directHref(x) : undefined, bad: failing, state: failing ? 'Failing' : 'Slow',
      about: `${many(x.errors, 'error')} in ${many(x.calls, 'call')} · 95% answered within ${n(Math.round(x.p95 || 0))} ms`, next: 'Open API traffic', href: `${base}/traffic` }; }),
    ...apiErrorRows(home?.apiErrors || [], projectId).map((e): Item => { const [word, path] = PAGE[e.kind] || ['Flow', 'flows']; return { key: `e${e.kind}${e.targetId}`, rank: 3, name: e.name || word, state: 'Failed calls', bad: true, since: e.at,
      about: [word, e.n > 1 && `${e.n} of the latest failures`, e.error || 'no message', all && nameOf(e.projectId)].filter(Boolean).join(' · '), next: `Open ${word.toLowerCase()}`, href: `/p/${e.projectId}/${path}/${e.targetId}` }; }),
    ...(o.staleData as any[]).map((d): Item => ({ key: `d${d.id}`, rank: d.stale ? 5 : 6, name: d.name || d.slug, state: d.stale ? 'Rejected' : 'Old', since: d.activeAt,
      about: `Data set · ${d.stale ? 'the latest rows were rejected, the ones before are used' : `${age(Number(d.ageHours))} old`}`, next: 'Open data health', href: `${base}/data-health` })),
  ].sort((a, b) => a.rank - b.rank);
  return (
    <div className="page-pad">
      <PageHead title="Overview" />
      <h2 className="text-[16px] text-[#161616] mb-2">Needs attention{items.length ? ` (${items.length})` : ''}</h2>
      <Table head={['Name', { label: 'State', width: '132px' }, { label: 'Since', width: '170px' }, { label: 'Next', width: '200px' }]} empty={items.length ? null : <Empty>Nothing needs attention right now</Empty>}>
        {items.map(i => (
          <tr key={i.key}>
            <Td className="!whitespace-normal py-2 leading-5"><span className="font-semibold break-words">{i.open ? <Link href={i.open} className="text-[#0f62fe] hover:underline">{i.name}</Link> : i.name}</span>
              <div className="text-[13px] text-[#525252] line-clamp-2 break-words" title={i.about}>{i.about}</div></Td>
            <Td><Tag tone={i.bad ? 'red' : 'orange'}>{i.state}</Tag></Td>
            <Td className="text-[#525252]">{i.since ? fmtTime(i.since) : '—'}</Td>
            <Td className="!whitespace-normal py-2 leading-5"><Link href={i.href} className="text-[#0f62fe] hover:underline">{i.next}</Link>{i.who && <div className="text-[13px] text-[#525252] break-words">{i.who}</div>}</Td>
          </tr>))}
      </Table>
      <p className="mt-4 text-[13px] text-[#525252] tabular-nums">
        {many(o.callsToday, 'REST API call')} in the last 24 hours{diff !== null && ` · ${diff >= 0 ? '+' : ''}${diff}% on the day before`}{o.bulkRunning ? ` · ${many(o.bulkRunning, 'bulk run')} in progress` : ''}
      </p>
    </div>
  );
}
