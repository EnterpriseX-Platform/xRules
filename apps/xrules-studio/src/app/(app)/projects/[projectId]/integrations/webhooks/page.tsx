'use client';
// Webhooks: signed callbacks (HMAC-SHA256, up to 8 tries) when chosen events occur. One page for the organization
// (/settings/webhooks, in Integration) and for a project, which shows the ones about its rules and the ones about all rules.
// A webhook about all rules is for administrators; whoever may edit integration in a project makes them for its rules.
import { useMemo, useState } from 'react';
import { useParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, projectsApi } from '@/lib/api';
import { mayDo, usePerms } from '@/lib/perms';
import { deliveryWord, hookRuleIds, mayManageHook } from '@/lib/webhook-rules';
import { useListRemove } from '@/lib/listRemove';
import { timeAgo } from '@/lib/when-words';
import { WebhookDeliveries } from '@/components/integration/WebhookDeliveries';
import { Btn, Input, Modal, Notice, PageHead, Table, Td } from '@/components/pipeline/ui';
import { CopyButton, Empty, OverflowMenu, Status } from '@/components/ui/frame';

const EVENTS = [
  { id: 'execute.success',   label: 'A call succeeded' },
  { id: 'execute.error',     label: 'A call failed' },
  { id: 'flow.success',      label: 'A flow ran' },
  { id: 'rule.published',    label: 'A rule was published' },
  { id: 'rule.archived',     label: 'A rule was archived' },
  { id: 'job.completed',     label: 'A job completed' },
  { id: 'job.failed',        label: 'A job failed' },
  { id: 'monitoring.alert',  label: 'A decision alert started or ended, or a unit did not go live as planned or was rolled back by its checks' },
];
const eventLabel = (id: string) => EVENTS.find(e => e.id === id)?.label || id;
/** "A call succeeded, a job failed" */
const sentWhen = (events?: string[]) => (events || []).map(eventLabel).map((l, i) => (i ? l[0].toLowerCase() + l.slice(1) : l)).join(', ');
// the ones that send now, then the ones that are off
const inOrder = (hooks: any[]) => [...hooks].sort((a, b) => Number(!!b.active) - Number(!!a.active) || String(a.name).localeCompare(String(b.name)));

type RuleChoice = { id: string; name: string; project: string };
/** The rules this person may have a webhook listen to, over all projects: a webhook may listen to rules of several. */
function useMyRules(on: boolean) {
  const perms = usePerms();
  const { data: projects } = useQuery({ queryKey: ['projects'], queryFn: projectsApi.list, enabled: on });
  const mine = useMemo(() => ((projects || []) as { id: string; name: string; myRole?: string }[]).filter(p => perms.admin || mayDo(perms, 'integration', 'edit', { projectId: p.id, role: p.myRole })), [projects, perms]);
  // a project whose rules cannot be read is left out, it does not empty the list
  const { data: rules } = useQuery({ queryKey: ['webhook-rules', mine.map(p => p.id).join()], enabled: on && !!projects, staleTime: 60_000,
    queryFn: async (): Promise<RuleChoice[]> => (await Promise.all(mine.map(p => api.get<any[]>(`/rules?project_id=${p.id}&names=1`).then(l => l.map(r => ({ id: r.id, name: r.name, project: p.name })), () => [])))).flat().sort((a, b) => a.name.localeCompare(b.name)) });
  return rules;
}

export default function WebhooksPage() {
  const qc = useQueryClient();
  const { projectId } = useParams<{ projectId: string }>(); const orgLevel = projectId.startsWith('_');
  const { admin } = usePerms();
  const { data: hooks = [], isSuccess, error } = useQuery({ queryKey: ['webhooks', projectId], queryFn: () => api.get<any[]>(orgLevel ? '/webhooks' : `/webhooks?project_id=${projectId}`) });
  const [form, setForm] = useState<any>(null);
  const rules = useMyRules(!admin || !!form);
  const mine = useMemo(() => new Set((rules || []).map(r => r.id)), [rules]);
  const mayAdd = admin || mine.size > 0; const may = (h: any) => mayManageHook(h, admin, mine); const anyMay = (hooks as any[]).some(may);
  const [secret, setSecret] = useState<{ name: string; value: string } | null>(null);
  const [log, setLog] = useState<any>(null);   // the webhook whose deliveries are open
  const inv = () => qc.invalidateQueries({ queryKey: ['webhooks'] });
  const upd = useMutation({ mutationFn: ({ id, body }: { id: string; body: any }) => api.put(`/webhooks/${id}`, body), onSettled: inv });
  const remove = useListRemove<any>({ queryKey: ['webhooks', projectId], also: [['webhooks']], noun: 'webhook', name: r => `"${r.name}"`, remove: r => api.del(`/webhooks/${r.id}`) });
  const add = mayAdd && <Btn onClick={() => setForm({})}>New webhook</Btn>;
  return (
    <div className="page-pad">
      <PageHead title="Webhooks" primary={add} />
      {secret && <div className="mb-4"><Notice kind="warning">
        Copy the secret of {secret.name} now. It is not shown again.
        <div className="mt-2 flex items-center gap-2"><code className="flex-1 min-w-0 bg-white px-2 py-1 font-mono text-[13px] break-all select-all">{secret.value}</code><CopyButton value={secret.value} label="Copy secret" /><Btn kind="ghost" onClick={() => setSecret(null)}>Close</Btn></div>
      </Notice></div>}
      {error && <div className="mb-4"><Notice kind="error">Couldn't load the webhooks: {(error as Error).message}</Notice></div>}
      <Table head={['Webhook', 'Sent when', 'Last sent', 'On', ...(anyMay ? [''] : [])]}
        empty={hooks.length ? null : isSuccess ? <Empty>No webhooks yet</Empty> : <></>}>
        {inOrder(hooks as any[]).map(h => (
          <tr key={h.id}>
            <Td className="py-1.5 !whitespace-normal max-w-[420px]"><div className="font-semibold break-words">{may(h) ? <button type="button" className="text-left text-[#0f62fe] hover:underline" onClick={() => setForm(h)}>{h.name}</button> : h.name}</div><div className="truncate font-mono text-[12px] text-[#525252]" title={h.url}>{h.url}</div></Td>
            <Td className="py-1.5 !whitespace-normal max-w-[380px]"><div>{sentWhen(h.events) || 'Never'}</div><div className="text-[12px] text-[#525252]">{h.ruleIds?.length ? `${h.ruleIds.length} ${h.ruleIds.length === 1 ? 'rule' : 'rules'}` : 'All rules'}</div></Td>
            <Td>{h.lastDelivery ? <Status tone={deliveryWord(h.lastDelivery).tone}>{`${deliveryWord(h.lastDelivery).word}, ${timeAgo(h.lastDelivery.at)}`}</Status> : 'Never'}</Td>
            <Td><input type="checkbox" aria-label={`${h.name} is on`} checked={!!h.active} disabled={!may(h) || upd.isPending} onChange={e => upd.mutate({ id: h.id, body: { active: e.target.checked } })} /></Td>
            {anyMay && <Td className="!px-2 w-12">{may(h) && <OverflowMenu small label={`More for ${h.name}`} items={[{ label: 'Edit', onClick: () => setForm(h) }, { label: 'Deliveries', onClick: () => setLog(h) }, { label: 'Delete', danger: true, disabled: remove.isBusy(h), onClick: () => remove.request(h) }]} />}</Td>}
          </tr>))}
      </Table>
      {form && <WebhookForm hook={form} admin={admin} rules={rules} onClose={() => setForm(null)} onDone={(name, value) => { setForm(null); if (value) setSecret({ name, value }); inv(); }} />}
      {log && <WebhookDeliveries hook={log} eventLabel={eventLabel} onClose={() => setLog(null)} />}
      {remove.confirm}
    </div>
  );
}

function WebhookForm({ hook, admin, rules, onClose, onDone }: { hook: any; admin: boolean; rules?: RuleChoice[]; onClose: () => void; onDone: (name: string, secret?: string) => void }) {
  const [name, setName] = useState<string>(hook.name || ''); const [url, setUrl] = useState<string>(hook.url || 'https://');
  const [events, setEvents] = useState<string[]>(hook.events || ['execute.success', 'execute.error']);
  const [all, setAll] = useState(admin && !hook.ruleIds?.length); const [picked, setPicked] = useState<string[]>(hook.ruleIds || []); const [find, setFind] = useState('');
  const [error, setError] = useState<string | null>(null);
  const ruleIds = hookRuleIds(all, picked);
  const save = useMutation({ mutationFn: () => (hook.id ? api.put<any>(`/webhooks/${hook.id}`, { name, url, events, ruleIds }) : api.post<any>('/webhooks', { name, url, events, ruleIds, active: true })),
    onSuccess: res => onDone(name, hook.id ? undefined : res.secret), onError: (e: any) => setError(e.message) });
  const known = [...EVENTS, ...events.filter(id => !EVENTS.some(e => e.id === id)).map(id => ({ id, label: id }))];
  // a rule that is no longer there can still be taken out
  const choice: RuleChoice[] = rules ? [...rules, ...(hook.ruleIds || []).filter((id: string) => !rules.some(r => r.id === id)).map((id: string) => ({ id, name: 'Rule not found', project: '' }))] : [];
  const q = find.trim().toLowerCase(); const shown = choice.filter(r => !q || `${r.name} ${r.project}`.toLowerCase().includes(q));
  return (
    <Modal title={hook.id ? hook.name : 'New webhook'} onClose={onClose} onSubmit={() => { setError(null); save.mutate(); }} submitLabel={hook.id ? 'Save' : 'Create webhook'} submitDisabled={save.isPending || !name.trim() || !/^https?:\/\/[^\s/]/.test(url.trim()) || !events.length || !ruleIds} error={error}>
      <Input id="wh-name" label="Name" value={name} onChange={setName} />
      <Input id="wh-url" label="Web address" type="url" mono value={url} onChange={setUrl} placeholder="https://example.com/webhooks/xrules" />
      <fieldset><legend className="text-[12px] text-[#525252] mb-1.5">Send when</legend>
        {known.map(e => (
          <label key={e.id} className="h-10 flex items-center gap-2 text-[14px] cursor-pointer">
            <input type="checkbox" checked={events.includes(e.id)} onChange={() => setEvents(x => (x.includes(e.id) ? x.filter(y => y !== e.id) : [...x, e.id]))} />{e.label}<span className="ml-auto font-mono text-[12px] text-[#525252]">{e.id}</span>
          </label>))}
      </fieldset>
      <fieldset><legend className="text-[12px] text-[#525252] mb-1.5">Rules{all || !picked.length ? '' : `, ${picked.length} chosen`}</legend>
        {admin && <>
          <label className="h-10 flex items-center gap-2 text-[14px] cursor-pointer"><input type="radio" name="wh-rules" checked={all} onChange={() => setAll(true)} />All rules of the organization</label>
          <label className="h-10 flex items-center gap-2 text-[14px] cursor-pointer"><input type="radio" name="wh-rules" checked={!all} onChange={() => setAll(false)} />Chosen rules</label>
        </>}
        {!all && <>
          {/* Enter in the search does not save the webhook */}
          {choice.length > 8 && <div onKeyDown={e => { if (e.key === 'Enter') e.preventDefault(); }}><Input id="wh-find" label="Find a rule" value={find} onChange={setFind} /></div>}
          <div className="max-h-[240px] overflow-y-auto" aria-busy={!rules}>
            {shown.map(r => (
              <label key={r.id} className="min-h-[40px] flex items-center gap-2 text-[14px] cursor-pointer">
                <input type="checkbox" checked={picked.includes(r.id)} onChange={() => setPicked(x => (x.includes(r.id) ? x.filter(y => y !== r.id) : [...x, r.id]))} />{r.name}<span className="ml-auto pl-3 text-[12px] text-[#525252]">{r.project}</span>
              </label>))}
            {rules && !shown.length && <div className="h-10 flex items-center text-[14px] text-[#525252]">No rule found</div>}
          </div>
        </>}
      </fieldset>
    </Modal>
  );
}
