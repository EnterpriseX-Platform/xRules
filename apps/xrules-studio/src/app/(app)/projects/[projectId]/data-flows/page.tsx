'use client';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { PageHead, Table, Td, Tag, Btn, fmtTime, cronText } from '@/components/pipeline/ui';
import { useCan, useCanFlow } from '@/lib/perms';
import { Status } from '@/components/ui/frame';

export default function DataFlowsPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const can = useCan({ projectId }); const mayEdit = can('integration');
  const canFlow = useCanFlow(projectId); const mayRun = canFlow({ kind: 'data' }) || can('data');   // a run fills a data set: whoever keeps the data may start it too
  const router = useRouter(); const qc = useQueryClient();
  const { data: flows } = useQuery({ queryKey: ['data-flows', projectId], queryFn: () => api.get<any[]>(`/data/flows?project_id=${projectId}`) });
  const create = useMutation({
    mutationFn: () => api.post<any>('/flows', { name: `Data flow ${(flows?.length || 0) + 1}`, projectId, kind: 'DATA', schedule: { cron: '0 23 * * *' },
      graph: { nodes: [
        { id: 'trigger', type: 'trigger', position: { x: 40, y: 60 }, data: { label: 'Nightly 23:00', cron: '0 23 * * *' } },
        { id: 'source', type: 'source', position: { x: 340, y: 60 }, data: { label: 'Source', sql: 'SELECT ' } },
        { id: 'write', type: 'write', position: { x: 640, y: 60 }, data: { label: 'Write Data Set' } }],
        edges: [{ id: 'e1', source: 'trigger', target: 'source' }, { id: 'e2', source: 'source', target: 'write' }] } }),
    onSuccess: f => router.push(`/p/${projectId}/data-flows/${f.id}`),
  });
  const run = useMutation({ meta: { failLabel: "Couldn't run" }, mutationFn: (id: string) => api.post(`/data/flows/${id}/run`), onSettled: () => qc.invalidateQueries({ queryKey: ['data-flows', projectId] }) });
  const failed = (flows || []).filter(f => f.lastRun?.state === 'ERROR').length;

  return (
    <div className="page-pad">
      <PageHead title="Data flows" status={failed > 0 && <Status tone="fail">{failed} failed in the latest run</Status>}
        primary={mayEdit && <Btn onClick={() => create.mutate()} disabled={create.isPending}>New data flow</Btn>} />
      <Table head={['Name', 'Source → target', 'Schedule', 'Last run', 'Rows', 'Next run', '']}
        empty={flows && !flows.length ? <div className="px-4 py-8 text-[14px] text-[#525252]">No data flows yet. A data flow fills a data set from a connection, on a schedule{mayEdit && <Btn kind="tertiary" className="mt-3" onClick={() => create.mutate()} disabled={create.isPending}>New data flow</Btn>}</div> : null}>
        {(flows || []).map(f => (
          <tr key={f.id} className="hover:bg-[#e8e8e8] cursor-pointer" onClick={() => router.push(`/p/${projectId}/data-flows/${f.id}`)}>
            <Td><span title={f.slug}>{f.name}</span>{f.status !== 'published' && <span className="text-[#525252]"> · draft</span>}</Td>
            <Td><span className="inline-flex items-center gap-2"><Tag>{f.source || '—'}</Tag>→{f.target ? <Link onClick={e => e.stopPropagation()} href={`/p/${projectId}/data-sets?slug=${f.target}`}><Tag tone="green">{f.target}</Tag></Link> : '—'}</span></Td>
            <Td><span title={f.schedule?.cron || ''}>{cronText(f.schedule?.cron)}</span>{f.schedule?.events?.length ? <span className="text-[12px] text-[#525252]"> · {f.schedule.events.join(', ')}</span> : null}</Td>
            <Td>{f.lastRun ? <div className="flex flex-col py-1"><span>{f.lastRun.state === 'COMPLETED' ? <Tag tone="green">Succeeded</Tag> : f.lastRun.state === 'ERROR' ? <Tag tone="red">Failed</Tag> : <Tag tone="blue">{f.lastRun.state.toLowerCase()}</Tag>}</span>
              <span className={`text-[12px] mt-0.5 whitespace-nowrap ${f.lastRun.state === 'ERROR' ? 'text-[#a2191f]' : 'text-[#525252]'}`}>{f.lastRun.state === 'ERROR' ? f.lastRun.error?.slice(0, 60) : `${fmtTime(f.lastRun.at)}${f.lastRun.ms != null ? ` · ${(f.lastRun.ms / 1000).toFixed(1)} s` : ''}`}</span></div> : '—'}</Td>
            <Td mono>{f.lastRun?.rows?.toLocaleString() ?? '—'}{f.lastRun?.rejected ? <span className="text-[#8a3800]"> (rejected {f.lastRun.rejected})</span> : null}</Td>
            <Td>{fmtTime(f.nextRunAt)}</Td>
            <Td>{mayRun && <button className="h-8 px-3 text-[#0f62fe] hover:bg-[#e0e0e0] disabled:opacity-40" disabled={f.status !== 'published' || run.isPending} onClick={e => { e.stopPropagation(); run.mutate(f.id); }}>Run</button>}</Td>
          </tr>
        ))}
      </Table>
    </div>
  );
}
