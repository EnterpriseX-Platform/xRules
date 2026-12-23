'use client';
// Flows that run in the background: failed first with what went wrong, then the ones still open.
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { PageHead, Table, Td, Notice, fmtTime } from '@/components/pipeline/ui';
import { Empty, Status } from '@/components/ui/frame';
import { useCanFlow } from '@/lib/perms';
import { jobState, jobTook, jobWhy, jobsInOrder } from '@/lib/job-state';
import { timeAgo } from '@/lib/when-words';

export default function JobsPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const mayStop = useCanFlow(projectId)({ kind: 'integration' });
  const qc = useQueryClient();
  const { data: rows, error } = useQuery({ queryKey: ['jobs', projectId], queryFn: () => api.get<any[]>(`/jobs?project_id=${projectId}`), refetchInterval: 5000 });
  // a job holds the id of its flow; its name is in the list of flows
  const { data: flows = [] } = useQuery({ queryKey: ['flows-all', projectId], queryFn: () => api.get<any[]>(`/flows?project_id=${projectId}`) });
  const stop = useMutation({ meta: { failLabel: "Couldn't stop the job" }, mutationFn: (id: string) => api.post(`/jobs/cancel/${id}`), onSuccess: () => qc.invalidateQueries({ queryKey: ['jobs', projectId] }) });
  const failed = (rows || []).filter(j => j.state === 'ERROR').length; const open = (rows || []).filter(j => jobState(j.state).open).length;
  const flowOf = (id: string) => (flows as any[]).find(f => f.id === id);
  const pageOf = (f: any) => `/p/${projectId}/${f.kind === 'data' ? 'data-flows' : 'flows'}/${f.id}`;
  return (
    <div className="page-pad">
      <PageHead title="Jobs" status={(failed > 0 || open > 0) && <span className="flex flex-wrap gap-x-3">{failed > 0 && <Status tone="fail">{failed} failed</Status>}{open > 0 && <Status tone="action">{open} still open</Status>}</span>} />
      {error && <div className="mb-4"><Notice kind="error">Couldn't load the jobs: {(error as Error).message}</Notice></div>}
      <Table head={['Flow', 'State', { label: 'What went wrong', width: '45%' }, 'Started', '']}
        empty={rows && !rows.length ? <Empty action={<Link className="h-9 rounded px-3.5 inline-flex items-center text-[13px] border border-[#c6c6c6] bg-white text-[#0f62fe] hover:bg-[#f4f4f4] hover:no-underline" href={`/p/${projectId}/flows`}>Open integration flows</Link>}>No jobs yet</Empty> : null}>
        {jobsInOrder(rows || []).map(j => { const s = jobState(j.state); const flow = flowOf(j.flowId); const name = flow?.name || 'A removed flow'; const why = jobWhy(j); const took = jobTook(j.startedAt, j.finishedAt); return (
          <tr key={j.id}>
            <Td className="py-1.5 !whitespace-normal min-w-[180px]"><div className="font-semibold break-words" title={`Job ${j.id}`}>{flow ? <Link className="text-[#0f62fe] hover:underline" href={pageOf(flow)}>{name}</Link> : name}</div>{j.flowVersion ? <div className="text-[12px] text-[#525252]">Version {j.flowVersion}</div> : null}</Td>
            <Td><Status tone={s.tone}>{s.word}</Status></Td>
            <Td className="py-1.5 !whitespace-normal"><div className="line-clamp-3 break-words" title={why || undefined}>{why}</div></Td>
            <Td className="py-1.5"><div title={fmtTime(j.startedAt || j.createdAt)}>{j.startedAt ? timeAgo(j.startedAt) : 'Not yet'}</div>{took && <div className="text-[12px] text-[#525252] tabular-nums">Took {took}</div>}</Td>
            <Td className="text-right">{mayStop && s.open && <button type="button" aria-label={`Stop ${name}`} disabled={stop.isPending} className="h-8 px-3 text-[#da1e28] hover:bg-[#fff1f1] disabled:text-[#8d8d8d]" onClick={() => stop.mutate(j.id)}>Stop</button>}</Td>
          </tr>); })}
      </Table>
    </div>
  );
}
