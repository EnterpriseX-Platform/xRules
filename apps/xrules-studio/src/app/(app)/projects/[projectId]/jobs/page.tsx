'use client';
// Runs of integration flows that go on in the background: which are still open, which failed and why.
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { PageHead, Table, Td, fmtTime } from '@/components/pipeline/ui';
import { Empty, Status } from '@/components/ui/frame';
import { useCanFlow } from '@/lib/perms';
import { jobState, jobTook } from '@/lib/job-state';

export default function JobsPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const mayStop = useCanFlow(projectId)({ kind: 'integration' });
  const qc = useQueryClient();
  const { data: rows } = useQuery({ queryKey: ['jobs', projectId], queryFn: () => api.get<any[]>(`/jobs?project_id=${projectId}`), refetchInterval: 5000 });
  // a job holds the id of its flow; its name is in the list of flows
  const { data: flows = [] } = useQuery({ queryKey: ['flows-all', projectId], queryFn: () => api.get<any[]>(`/flows?project_id=${projectId}`) });
  const stop = useMutation({ meta: { failLabel: "Couldn't stop the job" }, mutationFn: (id: string) => api.post(`/jobs/cancel/${id}`), onSuccess: () => qc.invalidateQueries({ queryKey: ['jobs', projectId] }) });
  const open = (rows || []).filter(j => jobState(j.state).open).length; const nameOf = (id: string) => (flows as any[]).find(f => f.id === id)?.name;
  return (
    <div className="page-pad">
      <PageHead title="Jobs" status={open > 0 && <Status tone="action">{open} open</Status>} />
      <Table head={['Flow', 'State', 'Started', { label: 'Took', right: true }, { label: 'What went wrong', width: '30%' }, '']}
        empty={rows && !rows.length ? <Empty action={<Link className="h-9 rounded px-3.5 inline-flex items-center text-[13px] border border-[#c6c6c6] bg-white text-[#0f62fe] hover:bg-[#f4f4f4] hover:no-underline" href={`/p/${projectId}/flows`}>Open integration flows</Link>}>No jobs yet</Empty> : null}>
        {(rows || []).map(j => { const s = jobState(j.state); const name = nameOf(j.flowId) || 'A removed flow'; const why = j.state === 'ERROR' ? [j.error, j.statusCode ? `answer ${j.statusCode}` : ''].filter(Boolean).join(' · ') || 'The flow stopped' : ''; return (
          <tr key={j.id}>
            <Td><span title={`Job ${j.id}`}>{nameOf(j.flowId) ? <Link className="text-[#0f62fe] hover:underline" href={`/p/${projectId}/flows/${j.flowId}`}>{name}</Link> : name}</span>{j.flowVersion ? <span className="text-[#525252]"> · version {j.flowVersion}</span> : null}</Td>
            <Td><Status tone={s.tone}>{s.word}</Status></Td>
            <Td>{fmtTime(j.startedAt || j.createdAt)}</Td>
            <Td className="text-right tabular-nums">{jobTook(j.startedAt, j.finishedAt) || '—'}</Td>
            <Td className="max-w-0 truncate"><span title={why || undefined}>{why}</span></Td>
            <Td className="text-right">{mayStop && s.open && <button type="button" aria-label={`Stop ${name}`} disabled={stop.isPending} className="h-8 px-3 text-[#da1e28] hover:bg-[#fff1f1] disabled:text-[#8d8d8d]" onClick={() => stop.mutate(j.id)}>Stop</button>}</Td>
          </tr>); })}
      </Table>
    </div>
  );
}
