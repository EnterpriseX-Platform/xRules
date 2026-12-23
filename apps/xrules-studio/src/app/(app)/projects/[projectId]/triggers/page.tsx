'use client';
import { useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { SchedulePicker } from '@/components/pipeline/SchedulePicker';
import { PageHead, Table, Td, Btn, Input, Notice, fmtTime, cronText, Modal } from '@/components/pipeline/ui';
import { Empty, Status } from '@/components/ui/frame';
import { timeAgo } from '@/lib/when-words';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { useCan, useCanFlow } from '@/lib/perms';
import { useProject } from '@/lib/store';

const TYPE: Record<string, string> = { schedule: 'Schedule', webhook: 'Webhook', manual: 'Manual', kafka: 'Event stream (Kafka)', data_sync: 'Data flow (fills a data set)' };
/** Failed at the last run first, then the ones that are on, then off, then drafts. */
const place = (t: any) => t.last && !t.last.ok ? 0 : t.status !== 'published' ? 3 : t.enabled ? 1 : 2;
const inOrder = (rows: any[]) => [...rows].sort((a, b) => place(a) - place(b) || String(a.name).localeCompare(String(b.name)));

export default function TriggersPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const can = useCan({ projectId }); const canFlow = useCanFlow(projectId); const mayEdit = can('integration');
  const mayRun = (t: any) => canFlow({ id: t.id, kind: t.kind }) || (t.kind === 'data' && can('data'));   // a data flow fills data sets: whoever keeps the data may start it
  const router = useRouter(); const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  // data flows belong to a project: from the triggers of every project, the project last worked in
  const current = useProject(s => s.currentProjectId); const flowsHome = !projectId.startsWith('_') ? `/p/${projectId}/data-flows` : current && !current.startsWith('_') ? `/p/${current}/data-flows` : '/projects';
  const eventPage = (id: string) => projectId.startsWith('_') ? `/triggers/events/${id}` : `/p/${projectId}/event-triggers/${id}`;
  const [f, setF] = useState({ name: '', type: 'schedule', cron: '0 23 * * *' });
  const { data: rows = [], isSuccess, error } = useQuery({ queryKey: ['triggers', projectId], queryFn: () => api.get<any[]>(`/platform/triggers?project_id=${projectId}`), refetchInterval: 10000 });
  const run = useMutation({ meta: { failLabel: "Couldn't run" }, mutationFn: (id: string) => api.post(`/platform/triggers/${id}/run`), onSettled: () => setTimeout(() => qc.invalidateQueries({ queryKey: ['triggers', projectId] }), 2500) });
  const create = useMutation({
    mutationFn: async () => {
      if (f.type === 'data_sync') { router.push(flowsHome); return null; }
      return api.post<any>('/flows', { name: f.name, projectId, kind: 'TRIGGER', graph: { nodes: [
        { id: 'trigger', type: 'trigger', position: { x: 40, y: 60 }, data: { label: TYPE[f.type], type: f.type, cron: f.type === 'schedule' ? f.cron : undefined, secret: f.type === 'webhook' ? Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2) : undefined,
          ...(f.type === 'kafka' ? { label: 'Event stream', idPath: 'eventId', retry: { maxAttempts: 3, backoffMs: 500 }, enabled: true } : {}) } }],
        edges: [] } });
    },
    onSuccess: fl => fl && router.push(f.type === 'kafka' ? eventPage(fl.id) : projectId.startsWith('_') ? `/triggers/${fl.id}` : `/p/${projectId}/flows/${fl.id}`),
  });
  const failed = rows.filter((t: any) => t.last && !t.last.ok).length;
  return (
    <div className="page-pad">
      <PageHead title="Triggers" status={failed > 0 && <Status tone="fail">{failed} failed at the last run</Status>} primary={mayEdit && <Btn onClick={() => setOpen(true)}>New trigger</Btn>} />
      {open && (
        <Modal title="New trigger" onClose={() => setOpen(false)} onSubmit={() => create.mutate()} submitLabel={f.type === 'data_sync' ? 'Open data flows' : 'Create trigger'} submitDisabled={(!f.name && f.type !== 'data_sync') || create.isPending}>
          <Input id="tr-name" label="Name" value={f.name} onChange={(v: string) => setF({ ...f, name: v })} />
          <div><div className="text-[12px] text-[#525252] mb-1.5">Starts on</div><Dropdown value={f.type} onChange={v => setF({ ...f, type: v })} options={Object.entries(TYPE).map(([value, label]) => ({ value, label }))} /></div>
          {f.type === 'schedule' && <SchedulePicker value={f.cron} onChange={(cron: string) => setF({ ...f, cron })} />}
        </Modal>
      )}
      {error && <div className="mb-4"><Notice kind="error">Couldn't load the triggers: {(error as Error).message}</Notice></div>}
      <Table head={['Trigger', 'Starts on', 'State', 'Last run', '']} empty={isSuccess && !rows.length ? <Empty>No triggers yet</Empty> : null}>
        {inOrder(rows).map((t: any) => (
          <tr key={t.id} className="hover:bg-[#e8e8e8] cursor-pointer" onClick={() => router.push(t.type === 'kafka' ? eventPage(t.id) : projectId.startsWith('_') ? (t.kind === 'data' ? `/data-sets/syncs/${t.id}` : `/triggers/${t.id}`) : (t.kind === 'data' ? `/p/${projectId}/data-flows/${t.id}` : `/p/${projectId}/flows/${t.id}`))}>
            <Td className="!whitespace-normal min-w-[180px]"><span className="font-semibold break-words" title={t.slug}>{t.name}</span></Td>
            <Td className="py-1.5 max-w-[320px]"><div>{TYPE[t.type] || t.type}</div>{(t.cron || t.webhookPath || t.topic) && <div className={`truncate text-[12px] text-[#525252] ${t.cron ? '' : 'font-mono'}`} title={t.webhookPath || t.topic || t.cron}>{t.cron ? cronText(t.cron) : t.webhookPath ? `POST ${t.webhookPath}` : t.topic}</div>}</Td>
            <Td>{t.status !== 'published' ? 'Draft' : t.enabled ? 'On' : 'Off'}</Td>
            <Td className="py-1.5 !whitespace-normal max-w-[320px]">{t.last ? <>
              <span className="inline-flex flex-wrap items-center gap-x-2" title={fmtTime(t.last.at)}><Status tone={t.last.ok ? 'pass' : 'fail'}>{t.last.ok ? 'Worked' : 'Failed'}</Status><span className="text-[12px] text-[#525252]">{timeAgo(t.last.at)}</span></span>
              {!t.last.ok && t.last.error && <div className="text-[12px] text-[#a2191f] line-clamp-2 break-words" title={t.last.error}>{t.last.error}</div>}
            </> : <span className="text-[#525252]">Never ran</span>}</Td>
            <Td className="text-right">{mayRun(t) && <button className="h-8 px-3 text-[#0f62fe] hover:bg-[#e0e0e0] disabled:opacity-40" disabled={t.status !== 'published'} onClick={e => { e.stopPropagation(); run.mutate(t.id); }}>Run now</button>}</Td>
          </tr>
        ))}
      </Table>
    </div>
  );
}
