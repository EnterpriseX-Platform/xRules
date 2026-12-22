'use client';
// Webhooks: signed callbacks (HMAC-SHA256, up to 5 tries) when chosen events occur. One page for the organization
// (/settings/webhooks, in Integration) and for a project, which shows the ones about its rules and the ones about all rules.
import { useState } from 'react';
import { useParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useCan } from '@/lib/perms';
import { useListRemove } from '@/lib/listRemove';
import { Btn, Input, Modal, Notice, PageHead, Table, Td } from '@/components/pipeline/ui';
import { CopyButton, OverflowMenu } from '@/components/ui/frame';

const EVENTS = [
  { id: 'execute.success',   label: 'A call succeeded' },
  { id: 'execute.error',     label: 'A call failed' },
  { id: 'rule.published',    label: 'A rule was published' },
  { id: 'rule.archived',     label: 'A rule was archived' },
  { id: 'job.completed',     label: 'A job completed' },
  { id: 'job.failed',        label: 'A job failed' },
  { id: 'monitoring.alert',  label: 'A decision alert started or ended' },
];
const eventLabel = (id: string) => EVENTS.find(e => e.id === id)?.label || id;

export default function WebhooksPage() {
  const qc = useQueryClient();
  const { projectId } = useParams<{ projectId: string }>(); const orgLevel = projectId.startsWith('_');
  const mayEdit = useCan({ projectId: orgLevel ? undefined : projectId })('integration');
  const { data: hooks = [], isSuccess, error } = useQuery({ queryKey: ['webhooks', projectId], queryFn: () => api.get<any[]>(orgLevel ? '/webhooks' : `/webhooks?project_id=${projectId}`) });
  const [form, setForm] = useState<any>(null); const [secret, setSecret] = useState<{ name: string; value: string } | null>(null);
  const inv = () => qc.invalidateQueries({ queryKey: ['webhooks'] });
  const upd = useMutation({ mutationFn: ({ id, body }: { id: string; body: any }) => api.put(`/webhooks/${id}`, body), onSettled: inv });
  const remove = useListRemove<any>({ queryKey: ['webhooks', projectId], also: [['webhooks']], noun: 'webhook', name: r => `"${r.name}"`, remove: r => api.del(`/webhooks/${r.id}`) });
  const add = mayEdit && <Btn onClick={() => setForm({})}>New webhook</Btn>;
  return (
    <div className="page-pad">
      <PageHead title="Webhooks" primary={add} />
      {secret && <div className="mb-4"><Notice kind="warning">
        Copy the secret of {secret.name} now. It is not shown again.
        <div className="mt-2 flex items-center gap-2"><code className="flex-1 min-w-0 bg-white px-2 py-1 font-mono text-[13px] break-all select-all">{secret.value}</code><CopyButton value={secret.value} label="Copy secret" /><Btn kind="ghost" onClick={() => setSecret(null)}>Close</Btn></div>
      </Notice></div>}
      {error && <div className="mb-4"><Notice kind="error">{(error as Error).message}</Notice></div>}
      <Table head={['Name', 'Address', 'Sent when', 'On', ...(mayEdit ? [''] : [])]}
        empty={hooks.length ? null : isSuccess ? <div className="px-4 py-4 flex flex-wrap items-center gap-4 text-[14px] text-[#525252]">No webhooks yet{mayEdit && <Btn kind="ghost" onClick={() => setForm({})}>New webhook</Btn>}</div> : <></>}>
        {(hooks as any[]).map(h => (
          <tr key={h.id}>
            <Td className="!whitespace-normal">{mayEdit ? <button type="button" className="text-left text-[#0f62fe] hover:underline" onClick={() => setForm(h)}>{h.name}</button> : h.name}</Td>
            <Td mono className="!whitespace-normal break-all">{h.url}</Td>
            <Td className="!whitespace-normal py-2">{(h.events || []).map(eventLabel).join(', ')}</Td>
            <Td><input type="checkbox" aria-label={`${h.name} is on`} checked={!!h.active} disabled={!mayEdit || upd.isPending} onChange={e => upd.mutate({ id: h.id, body: { active: e.target.checked } })} /></Td>
            {mayEdit && <Td className="!px-2 w-12"><OverflowMenu small label={`More for ${h.name}`} items={[{ label: 'Edit', onClick: () => setForm(h) }, { label: 'Delete', danger: true, disabled: remove.isBusy(h), onClick: () => remove.request(h) }]} /></Td>}
          </tr>))}
      </Table>
      {form && <WebhookForm hook={form} onClose={() => setForm(null)} onDone={(name, value) => { setForm(null); if (value) setSecret({ name, value }); inv(); }} />}
      {remove.confirm}
    </div>
  );
}

function WebhookForm({ hook, onClose, onDone }: { hook: any; onClose: () => void; onDone: (name: string, secret?: string) => void }) {
  const [name, setName] = useState<string>(hook.name || ''); const [url, setUrl] = useState<string>(hook.url || 'https://');
  const [events, setEvents] = useState<string[]>(hook.events || ['execute.success', 'execute.error']);
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({ mutationFn: () => (hook.id ? api.put<any>(`/webhooks/${hook.id}`, { name, url, events }) : api.post<any>('/webhooks', { name, url, events, active: true })),
    onSuccess: res => onDone(name, hook.id ? undefined : res.secret), onError: (e: any) => setError(e.message) });
  const known = [...EVENTS, ...events.filter(id => !EVENTS.some(e => e.id === id)).map(id => ({ id, label: id }))];
  return (
    <Modal title={hook.id ? hook.name : 'New webhook'} onClose={onClose} onSubmit={() => { setError(null); save.mutate(); }} submitLabel={hook.id ? 'Save' : 'Create webhook'} submitDisabled={save.isPending || !name.trim() || !/^https?:\/\/[^\s/]/.test(url.trim()) || !events.length} error={error}>
      <Input id="wh-name" label="Name" value={name} onChange={setName} />
      <Input id="wh-url" label="Web address" type="url" mono value={url} onChange={setUrl} placeholder="https://example.com/webhooks/xrules" />
      <fieldset><legend className="text-[12px] text-[#525252] mb-1.5">Send when</legend>
        {known.map(e => (
          <label key={e.id} className="h-10 flex items-center gap-2 text-[14px] cursor-pointer">
            <input type="checkbox" checked={events.includes(e.id)} onChange={() => setEvents(x => (x.includes(e.id) ? x.filter(y => y !== e.id) : [...x, e.id]))} />{e.label}<span className="ml-auto font-mono text-[12px] text-[#525252]">{e.id}</span>
          </label>))}
      </fieldset>
    </Modal>
  );
}
