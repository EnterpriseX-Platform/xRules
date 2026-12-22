'use client';
import { appLocale } from '@/lib/locale';
import { OrgTabs } from '@/components/layout/OrgTabs';
import { useParams as useOrgParams } from 'next/navigation';
// API Keys: one key per calling system; which APIs it may call, limit per minute, expiry, on/off.
import { useState } from 'react';
import { useParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, apiKeysApi } from '@/lib/api';
import { useAuth } from '@/lib/store';
import { PageHead, Table, Td, Tag, Btn, Input, Panel, Notice, Tabs, fmtTime, Modal } from '@/components/pipeline/ui';
import { usePerms } from '@/lib/perms';
import { useListRemove } from '@/lib/listRemove';
import Link from 'next/link';

// execute = call rules and flows · read = list published rules, their versions and input/output schema
const SCOPES = [{ id: 'execute', label: 'Execute' }, { id: 'read', label: 'Read rule catalogue' }];

const fmtDay = (s: string) => new Date(s).toLocaleDateString(appLocale(), { day: 'numeric', month: 'short', year: 'numeric' });

export default function ApiKeysPage() {
  const perms = usePerms();
  const { projectId } = useParams<{ projectId: string }>();
  const qc = useQueryClient();
  const ws = useAuth((s: any) => s.workspace);
  const tenant = useAuth((s: any) => s.user?.tenantId);
  const wsSlug = ws?.slug || tenant || '';
  const [tab, setTab] = useState('Keys');
  const [open, setOpen] = useState(false);
  const [f, setF] = useState<any>({ name: '', systemName: '', specIds: [] as string[], scopes: ['execute'] as string[], rate: '600', days: '' });
  const [created, setCreated] = useState<any>(null);
  const { data: keys = [], error: listError, isSuccess } = useQuery({ queryKey: ['keys', wsSlug, projectId], queryFn: () => apiKeysApi.list(wsSlug, projectId) });
  const { data: specs = [] } = useQuery({ queryKey: ['specs', projectId], queryFn: () => api.get<any[]>(`/platform/specs?project_id=${projectId}`) });
  // a key may call APIs of any project: name them from every project of the organization
  const { data: allSpecs = [] } = useQuery({ queryKey: ['specs', '_all'], queryFn: () => api.get<any[]>('/platform/specs?project_id=_all') });
  const specName: Record<string, string> = Object.fromEntries([...(allSpecs as any[]), ...(specs as any[])].map(s => [s.id, s.name]));
  const orgLevel = String(useOrgParams<any>()?.projectId || '').startsWith('_');
  // seen from a project: how many of the organization's keys are left out because they are limited to something else
  const { data: orgKeys } = useQuery({ queryKey: ['keys', wsSlug, '_all'], queryFn: () => apiKeysApi.list(wsSlug), enabled: !orgLevel && !!wsSlug });
  const elsewhere = orgLevel || !orgKeys || !isSuccess ? 0 : (orgKeys as any[]).filter(o => !(keys as any[]).some(k => k.id === o.id)).length;
  const mayManage = perms.admin && perms.capabilities?.manage_api_keys !== false;
  const remove = useListRemove<any>({ queryKey: ['keys', wsSlug, projectId], also: [['keys']], noun: 'API key', name: k => k.name, remove: k => apiKeysApi.remove(k.id),
    effect: k => <><div className="font-mono text-[13px] text-[#525252] mb-2">{k.prefix}</div>{k.active !== false ? 'This key is on. ' : ''}{k.lastUsedAt ? `Last used ${fmtDay(k.lastUsedAt)}. ` : 'Never used. '}Calls with this key will be refused.</> });
  const inv = () => qc.invalidateQueries({ queryKey: ['keys'] });
  const create = useMutation({ meta: { silent: true }, mutationFn: () => api.post<any>('/api-keys', { name: f.name, systemName: f.systemName, specIds: f.specIds, scopes: f.scopes, rateLimitPerMin: Number(f.rate) || 600, expiresInDays: f.days ? Number(f.days) : undefined, workspaceSlug: wsSlug }), onSuccess: k => { setCreated(k); setOpen(false); inv(); } });
  const upd = useMutation({ mutationFn: ({ id, body }: any) => api.put(`/api-keys/${id}`, body), onSuccess: inv });
  const toggleScope = (sc: string) => setF({ ...f, scopes: f.scopes.includes(sc) ? f.scopes.filter((x: string) => x !== sc) : [...f.scopes, sc] });
  const toggleSpec = (id: string) => setF({ ...f, specIds: f.specIds.includes(id) ? f.specIds.filter((x: string) => x !== id) : [...f.specIds, id] });
  return (
    <div className="page-pad">
      <OrgTabs off={!orgLevel}>
      <PageHead title="API keys" actions={mayManage ? (tab === 'Keys' ? <Btn onClick={() => setOpen(true)}>New key</Btn> : undefined) : undefined} />
      {!orgLevel && <Tabs tabs={['Keys', 'Webhooks']} value={tab} onChange={setTab} />}
      {tab === 'Keys' && <>
        {created && <div className="mb-4"><Notice kind="success">Key created. Copy it now; it will not be shown again<div className="font-mono text-[13px] mt-2 bg-white px-2 py-1 select-all">{created.key}</div></Notice></div>}
        {open && (
          <Modal title="New key" onClose={() => setOpen(false)} wide onSubmit={() => create.mutate()} submitLabel={create.isPending ? 'Creating…' : 'Create'} submitDisabled={!f.name || !f.scopes.length || create.isPending} error={create.error ? String((create.error as any).message) : null}>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <Input id="k-name" label="Name" value={f.name} onChange={(v: string) => setF({ ...f, name: v })} placeholder="bpn-prod" />
              <Input id="k-sys" label="Calling system" value={f.systemName} onChange={(v: string) => setF({ ...f, systemName: v })} placeholder="BPN" />
              <Input id="k-rate" label="Requests per minute" mono value={f.rate} onChange={(v: string) => setF({ ...f, rate: v })} />
              <Input id="k-days" label="Expires in (days)" mono value={f.days} onChange={(v: string) => setF({ ...f, days: v })} placeholder="Never" />
            </div>
            <div className="mt-4 text-[12px] text-[#525252] mb-1.5">Scopes</div>
            <div className="flex gap-6 text-[14px]">{SCOPES.map(sc => <label key={sc.id} className="flex items-center gap-2"><input type="checkbox" checked={f.scopes.includes(sc.id)} onChange={() => toggleScope(sc.id)} />{sc.label} <span className="font-mono text-[12px] text-[#525252]">{sc.id}</span></label>)}</div>
            <div className="mt-4 text-[12px] text-[#525252] mb-1.5">May call</div>
            <div className="space-y-1">{(specs as any[]).map(s => <label key={s.id} className="flex items-center gap-2 text-[14px]"><input type="checkbox" checked={f.specIds.includes(s.id)} onChange={() => toggleSpec(s.id)} />{s.name} <span className="font-mono text-[12px] text-[#525252]">{s.url}</span></label>)}</div>
          </Modal>
        )}
        {listError && <div className="mb-4"><Notice kind="error">Couldn't load the keys: {String((listError as any).message)}</Notice></div>}
        <Table head={['Key', 'System', 'Scopes', 'May call', 'Per min', 'Expires', 'Last used', 'On', ...(mayManage ? [''] : [])]} empty={!keys.length && isSuccess ? <div className="px-4 py-6 text-[14px] text-[#525252]">{orgLevel ? 'No keys yet' : 'No keys for this project yet'}</div> : null}>
          {(keys as any[]).map(k => {
            const expiring = k.expiresAt && new Date(k.expiresAt).getTime() - Date.now() < 14 * 86400_000;
            return (
              <tr key={k.id}>
                <Td><div className="font-semibold">{k.name}</div><div className="font-mono text-[12px] text-[#525252]">{k.prefix}</div></Td>
                <Td>{k.systemName || '—'}</Td>
                <Td className="!whitespace-normal text-[13px]">{(k.scopes || []).join(', ')}</Td>
                <Td className="!whitespace-normal text-[13px]">{(k.specIds || []).map((id: string) => specName[id] || 'Removed API').join(', ') || <span className="text-[#525252]">{(k.scopes || []).includes('execute') ? 'Rules, scorecards and models' : 'None yet'}</span>}</Td>
                <Td mono>{k.rateLimitPerMin}</Td>
                <Td className="whitespace-nowrap">{k.expiresAt ? <span className={expiring ? 'text-[#8a3800]' : ''}>{fmtDay(k.expiresAt)}</span> : 'Never'}</Td>
                <Td className="whitespace-nowrap">{k.lastUsedAt ? fmtDay(k.lastUsedAt) : '—'}</Td>
                <Td><input type="checkbox" aria-label={`${k.name} on`} checked={k.active !== false} disabled={!mayManage} onChange={e => upd.mutate({ id: k.id, body: { active: e.target.checked } })} /></Td>
                {mayManage && <Td className="whitespace-nowrap text-right"><button type="button" aria-label={`Delete ${k.name}`} className="h-8 px-3 text-[14px] text-[#da1e28] hover:bg-[#fff1f1] disabled:text-[#8d8d8d]" disabled={remove.isBusy(k)} onClick={() => remove.request(k)}>Delete</button></Td>}
              </tr>
            );
          })}
        </Table>
        {elsewhere > 0 && <div className="mt-4 text-[14px] text-[#525252]">{elsewhere} {keys.length ? 'more ' : ''}organization key{elsewhere === 1 ? '' : 's'} cannot call this project · <Link href="/settings/api-keys" className="text-[#0f62fe] hover:underline">Organization API keys</Link></div>}
        {remove.confirm}
      </>}
      {tab === 'Webhooks' && <WebhooksTab />}
      </OrgTabs>
    </div>
  );
}

function WebhooksTab() {
  const { data: hooks = [] } = useQuery({ queryKey: ['webhooks'], queryFn: () => api.get<any[]>('/webhooks') });
  return (
    <Table head={['Name', 'URL', 'Events', 'Status']} empty={!(hooks as any[]).length ? <div className="px-4 py-6 text-[14px] text-[#525252]">No webhooks yet</div> : null}>
      {(hooks as any[]).map(h => <tr key={h.id}><Td>{h.name}</Td><Td mono>{h.url}</Td><Td className="text-[13px]">{(h.events || []).join(', ')}</Td><Td>{h.active ? <Tag tone="green">On</Tag> : <Tag>Off</Tag>}</Td></tr>)}
    </Table>
  );
}
