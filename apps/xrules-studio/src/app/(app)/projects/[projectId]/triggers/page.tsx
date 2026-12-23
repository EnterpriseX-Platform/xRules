'use client';
import { useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { SchedulePicker } from '@/components/pipeline/SchedulePicker';
import { PageHead, Table, Td, Tag, Btn, Input, Panel, fmtTime, cronText, Modal } from '@/components/pipeline/ui';
import { Empty } from '@/components/ui/frame';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { useCan, useCanFlow } from '@/lib/perms';
import { useProject } from '@/lib/store';

const TYPE: Record<string, string> = { schedule: 'Schedule', webhook: 'Webhook', manual: 'Manual', kafka: 'Event stream (Kafka)', data_sync: 'Data flow (fills a data set)' };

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
  const { data: rows = [] } = useQuery({ queryKey: ['triggers', projectId], queryFn: () => api.get<any[]>(`/platform/triggers?project_id=${projectId}`), refetchInterval: 10000 });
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
  return (
    <div className="page-pad">
      <PageHead title="Triggers" primary={mayEdit && <Btn onClick={() => setOpen(true)}>New trigger</Btn>} />
      {open && (
        <Modal title="New trigger" onClose={() => setOpen(false)} wide onSubmit={() => create.mutate()} submitLabel={f.type === 'data_sync' ? 'Open data flows' : 'Create'} submitDisabled={(!f.name && f.type !== 'data_sync') || create.isPending}>
          <div className="grid gap-4 md:grid-cols-3">
            <Input id="tr-name" label="Name" value={f.name} onChange={(v: string) => setF({ ...f, name: v })} />
            <div><div className="text-[12px] text-[#525252] mb-1.5">Starts on</div><Dropdown value={f.type} onChange={v => setF({ ...f, type: v })} options={Object.entries(TYPE).map(([value, label]) => ({ value, label }))} /></div>
            {f.type === 'schedule' && <div className="md:col-span-3"><SchedulePicker value={f.cron} onChange={(cron: string) => setF({ ...f, cron })} /></div>}
          </div>
        </Modal>
      )}
      <Table head={['Name', 'Starts on', 'Status', 'Last run', '']} empty={!rows.length ? <Empty>No triggers yet</Empty> : null}>
        {rows.map((t: any) => (
          <tr key={t.id} className="hover:bg-[#e8e8e8] cursor-pointer" onClick={() => router.push(t.type === 'kafka' ? eventPage(t.id) : projectId.startsWith('_') ? (t.kind === 'data' ? `/data-sets/syncs/${t.id}` : `/triggers/${t.id}`) : (t.kind === 'data' ? `/p/${projectId}/data-flows/${t.id}` : `/p/${projectId}/flows/${t.id}`))}>
            <Td className="max-w-[260px] truncate"><span title={t.slug}>{t.name}</span></Td>
            <Td className="max-w-[340px]"><div className="truncate" title={t.webhookPath || t.topic || undefined}>{TYPE[t.type] || t.type}{t.cron && <span className="text-[#525252]"> · {cronText(t.cron)}</span>}{t.webhookPath && <span className="font-mono text-[12px] text-[#525252]"> · POST {t.webhookPath}</span>}{t.topic && <span className="font-mono text-[12px] text-[#525252]"> · {t.topic}</span>}</div></Td>
            <Td>{t.status === 'published' ? (t.enabled ? <Tag tone="green">Enabled</Tag> : <Tag>Disabled</Tag>) : <Tag>Draft</Tag>}</Td>
            <Td>{t.last ? <span className="flex items-center gap-2">{t.last.ok ? <Tag tone="green">Succeeded</Tag> : <Tag tone="red">Failed</Tag>}<span className="text-[12px] text-[#525252]">{fmtTime(t.last.at)}</span></span> : '—'}</Td>
            <Td className="text-right">{mayRun(t) && <button className="h-8 px-3 text-[#0f62fe] hover:bg-[#e0e0e0] disabled:opacity-40" disabled={t.status !== 'published'} onClick={e => { e.stopPropagation(); run.mutate(t.id); }}>Run now</button>}</Td>
          </tr>
        ))}
      </Table>
    </div>
  );
}
