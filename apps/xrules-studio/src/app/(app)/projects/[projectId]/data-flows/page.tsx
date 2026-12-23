'use client';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { PageHead, Table, Td, Btn, Notice, fmtTime, cronText } from '@/components/pipeline/ui';
import { useCan, useCanFlow } from '@/lib/perms';
import { Empty, Status, type Tone } from '@/components/ui/frame';
import { timeAgo } from '@/lib/when-words';

/** The last run in a word; rows it rejected are said beside it. */
const ranAs = (state: string): { word: string; tone: Tone } => state === 'COMPLETED' ? { word: 'Worked', tone: 'pass' } : state === 'ERROR' ? { word: 'Failed', tone: 'fail' } : state === 'RUNNING' ? { word: 'Running', tone: 'action' } : { word: state[0] + state.slice(1).toLowerCase(), tone: 'draft' };
/** Failed at the last run first, drafts last. */
const place = (f: any) => f.lastRun?.state === 'ERROR' ? 0 : f.status === 'published' ? 1 : 2;
const inOrder = (flows: any[]) => [...flows].sort((a, b) => place(a) - place(b) || String(a.name).localeCompare(String(b.name)));
const took = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

export default function DataFlowsPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const can = useCan({ projectId }); const mayEdit = can('integration');
  const canFlow = useCanFlow(projectId); const mayRun = canFlow({ kind: 'data' }) || can('data');   // a run fills a data set: whoever keeps the data may start it too
  const router = useRouter(); const qc = useQueryClient();
  const { data: flows, error } = useQuery({ queryKey: ['data-flows', projectId], queryFn: () => api.get<any[]>(`/data/flows?project_id=${projectId}`) });
  const create = useMutation({
    mutationFn: () => api.post<any>('/flows', { name: `Data flow ${(flows?.length || 0) + 1}`, projectId, kind: 'DATA', schedule: { cron: '0 23 * * *' },
      graph: { nodes: [
        { id: 'trigger', type: 'trigger', position: { x: 40, y: 60 }, data: { label: 'Nightly 23:00', cron: '0 23 * * *' } },
        { id: 'source', type: 'source', position: { x: 340, y: 60 }, data: { label: 'Source', sql: 'SELECT ' } },
        { id: 'write', type: 'write', position: { x: 640, y: 60 }, data: { label: 'Write data set' } }],
        edges: [{ id: 'e1', source: 'trigger', target: 'source' }, { id: 'e2', source: 'source', target: 'write' }] } }),
    onSuccess: f => router.push(`/p/${projectId}/data-flows/${f.id}`),
  });
  const run = useMutation({ meta: { failLabel: "Couldn't run" }, mutationFn: (id: string) => api.post(`/data/flows/${id}/run`), onSettled: () => qc.invalidateQueries({ queryKey: ['data-flows', projectId] }) });
  const failed = (flows || []).filter(f => f.lastRun?.state === 'ERROR').length;

  return (
    <div className="page-pad">
      <PageHead title="Data flows" status={failed > 0 && <Status tone="fail">{failed} failed at the last run</Status>}
        primary={mayEdit && <Btn onClick={() => create.mutate()} disabled={create.isPending}>New data flow</Btn>} />
      {error && <div className="mb-4"><Notice kind="error">Couldn't load the data flows: {(error as Error).message}</Notice></div>}
      <Table head={['Data flow', 'Schedule', 'Last run', '']}
        empty={flows && !flows.length ? <Empty>No data flows yet</Empty> : null}>
        {inOrder(flows || []).map(f => { const last = f.lastRun; const as = last && ranAs(last.state); return (
          <tr key={f.id} className="hover:bg-[#e8e8e8] cursor-pointer" onClick={() => router.push(`/p/${projectId}/data-flows/${f.id}`)}>
            <Td className="py-1.5 !whitespace-normal min-w-[220px]"><div className="font-semibold break-words" title={f.slug}>{f.name}</div>
              <div className="text-[12px] text-[#525252]">{f.status !== 'published' && 'Draft · '}{f.source || 'No source'} → {f.target ? <Link className="text-[#0f62fe] hover:underline" onClick={e => e.stopPropagation()} href={`/p/${projectId}/data-sets?slug=${f.target}`}>{f.target}</Link> : 'no data set'}</div></Td>
            <Td className="py-1.5 !whitespace-normal max-w-[260px]"><div title={f.schedule?.cron || undefined}>{cronText(f.schedule?.cron)}</div>
              {(f.nextRunAt || f.schedule?.events?.length > 0) && <div className="text-[12px] text-[#525252]">{[f.nextRunAt ? `Next ${fmtTime(f.nextRunAt)}` : '', f.schedule?.events?.length ? `also on ${f.schedule.events.join(', ')}` : ''].filter(Boolean).join(' · ')}</div>}</Td>
            <Td className="py-1.5 !whitespace-normal max-w-[360px]">{last && as ? <>
              <span className="inline-flex flex-wrap items-center gap-x-2" title={fmtTime(last.at)}><Status tone={as.tone}>{as.word}</Status><span className="text-[12px] text-[#525252]">{[timeAgo(last.at), last.ms != null ? took(last.ms) : ''].filter(Boolean).join(' · ')}</span></span>
              {last.state === 'ERROR' ? last.error && <div className="text-[12px] text-[#a2191f] line-clamp-2 break-words" title={last.error}>{last.error}</div>
                : last.rows != null && <div className="text-[12px] text-[#525252]">{last.rows.toLocaleString()} rows{last.rejected ? <span className="text-[#8a3800]"> · {last.rejected.toLocaleString()} rejected</span> : ''}</div>}
            </> : <span className="text-[#525252]">Never ran</span>}</Td>
            <Td>{mayRun && <button className="h-8 px-3 text-[#0f62fe] hover:bg-[#e0e0e0] disabled:opacity-40" disabled={f.status !== 'published' || run.isPending} onClick={e => { e.stopPropagation(); run.mutate(f.id); }}>Run now</button>}</Td>
          </tr>); })}
      </Table>
    </div>
  );
}
