'use client';
import { appLocale } from '@/lib/locale';
// API keys (Integration): one key per calling system. Who uses it, what it may call, when it ends; the ones that end come first.
import { useState } from 'react';
import { useParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, apiKeysApi } from '@/lib/api';
import { useAuth } from '@/lib/store';
import { PageHead, Table, Td, Btn, Input, Notice, Modal } from '@/components/pipeline/ui';
import { MoreOptions } from '@/components/pipeline/MoreOptions';
import { CopyButton, Empty, OverflowMenu, Status } from '@/components/ui/frame';
import { endingOf, timeAgo } from '@/lib/when-words';
import { usePerms } from '@/lib/perms';
import { useListRemove } from '@/lib/listRemove';
import Link from 'next/link';

// execute = call rules and flows · read = list published rules, their versions and input/output schema
const SCOPES = [{ id: 'execute', label: 'Run rules and flows' }, { id: 'read', label: 'Read the list of published rules' }];
const NEW = { name: '', systemName: '', specIds: [] as string[], scopes: ['execute'] as string[], rate: '600', days: '' };

const fmtDay = (s: string) => new Date(s).toLocaleDateString(appLocale(), { day: 'numeric', month: 'short', year: 'numeric' });

/** Keys somebody has to act on first (ended, then ending soon), then the ones in use, then the ones that are off. */
const place = (k: any) => k.active === false ? 3 : { over: 0, soon: 1, later: 2, never: 2 }[endingOf(k.expiresAt).state];
const inOrder = (keys: any[]) => [...keys].sort((a, b) => place(a) - place(b) || (place(a) < 2 ? +new Date(a.expiresAt) - +new Date(b.expiresAt) : String(a.name).localeCompare(String(b.name))));
const limit = (n: number) => `${n.toLocaleString(appLocale())} per minute`;

export default function ApiKeysPage() {
  const perms = usePerms();
  const { projectId } = useParams<{ projectId: string }>();
  const qc = useQueryClient();
  const ws = useAuth((s: any) => s.workspace);
  const tenant = useAuth((s: any) => s.user?.tenantId);
  const wsSlug = ws?.slug || tenant || '';
  const [open, setOpen] = useState(false);
  const [f, setF] = useState<any>(NEW);
  const [replaces, setReplaces] = useState<{ name: string; works: boolean } | null>(null);   // the key the new one takes over from
  const [created, setCreated] = useState<any>(null);
  const { data: keys = [], error: listError, isSuccess } = useQuery({ queryKey: ['keys', wsSlug, projectId], queryFn: () => apiKeysApi.list(wsSlug, projectId) });
  const { data: specs = [] } = useQuery({ queryKey: ['specs', projectId], queryFn: () => api.get<any[]>(`/platform/specs?project_id=${projectId}`) });
  // a key may call APIs of any project: name them from every project of the organization
  const { data: allSpecs = [] } = useQuery({ queryKey: ['specs', '_all'], queryFn: () => api.get<any[]>('/platform/specs?project_id=_all') });
  const specName: Record<string, string> = Object.fromEntries([...(allSpecs as any[]), ...(specs as any[])].map(s => [s.id, s.name]));
  const orgLevel = projectId.startsWith('_');
  // seen from a project: how many of the organization's keys are left out because they are limited to something else
  const { data: orgKeys } = useQuery({ queryKey: ['keys', wsSlug, '_all'], queryFn: () => apiKeysApi.list(wsSlug), enabled: !orgLevel && !!wsSlug });
  const elsewhere = orgLevel || !orgKeys || !isSuccess ? 0 : (orgKeys as any[]).filter(o => !(keys as any[]).some(k => k.id === o.id)).length;
  const mayManage = perms.admin && perms.capabilities?.manage_api_keys !== false;
  const remove = useListRemove<any>({ queryKey: ['keys', wsSlug, projectId], also: [['keys']], noun: 'API key', name: k => k.name, remove: k => apiKeysApi.remove(k.id),
    effect: k => <><div className="font-mono text-[13px] text-[#525252] mb-2">{k.prefix}</div>{k.active !== false ? 'This key is on. ' : ''}{k.lastUsedAt ? `Last used ${fmtDay(k.lastUsedAt)}. ` : 'Never used. '}Calls with this key will be refused.</> });
  const inv = () => qc.invalidateQueries({ queryKey: ['keys'] });
  const create = useMutation({ meta: { silent: true }, mutationFn: () => api.post<any>('/api-keys', { name: f.name, systemName: f.systemName, specIds: f.specIds, scopes: f.scopes, rateLimitPerMin: Number(f.rate) || 600, expiresInDays: f.days ? Number(f.days) : undefined, workspaceSlug: wsSlug }), onSuccess: k => { setCreated({ ...k, replaces }); setOpen(false); inv(); } });
  const upd = useMutation({ mutationFn: ({ id, body }: any) => api.put(`/api-keys/${id}`, body), onSuccess: inv });
  const start = (from?: any) => {
    create.reset(); setReplaces(from ? { name: from.name, works: from.active !== false && endingOf(from.expiresAt).state !== 'over' } : null); setOpen(true);
    setF(from ? { name: '', systemName: from.systemName || '', specIds: from.specIds || [], scopes: from.scopes?.length ? from.scopes : ['execute'], rate: String(from.rateLimitPerMin ?? 600), days: '' } : NEW);
  };
  const ordered = inOrder(keys as any[]); const urgent = ordered.filter(k => place(k) < 2).length;
  // an API of another project, or one that was removed, stays in the list while the key being replaced has it
  const choices: { id: string; name: string; url?: string }[] = [...(specs as any[]), ...f.specIds.filter((id: string) => !(specs as any[]).some(s => s.id === id)).map((id: string) => (allSpecs as any[]).find(s => s.id === id) || { id, name: 'Removed API' })];
  const mayCall = (k: any): string => (k.specIds || []).map((id: string) => specName[id] || 'Removed API').join(', ')
    || (k.operationIds?.length ? `${k.operationIds.length} API operation${k.operationIds.length === 1 ? '' : 's'}` : (k.scopes || []).includes('execute') ? 'Rules, scorecards and models' : 'Nothing yet');
  const toggleScope = (sc: string) => setF({ ...f, scopes: f.scopes.includes(sc) ? f.scopes.filter((x: string) => x !== sc) : [...f.scopes, sc] });
  const toggleSpec = (id: string) => setF({ ...f, specIds: f.specIds.includes(id) ? f.specIds.filter((x: string) => x !== id) : [...f.specIds, id] });
  return (
    <div className="page-pad">
      <PageHead title="API keys" status={urgent > 0 && <Status tone="attn">{urgent} ended or ending soon</Status>} primary={mayManage && <Btn onClick={() => start()}>New key</Btn>} more={[{ label: 'Webhooks', href: '/settings/webhooks' }]} />
      {created && <div className="mb-4"><Notice kind="success">Copy the new key now. It is not shown again.{created.replaces?.works ? ` ${created.replaces.name} keeps working until you turn it off.` : ''}
        <div className="mt-2 flex items-center gap-2"><code className="flex-1 min-w-0 bg-white px-2 py-1 font-mono text-[13px] break-all select-all">{created.key}</code><CopyButton value={created.key} label="Copy key" /><Btn kind="ghost" onClick={() => setCreated(null)}>Close</Btn></div>
      </Notice></div>}
      {open && (
        <Modal title={replaces ? `New key to replace ${replaces.name}` : 'New key'} onClose={() => setOpen(false)} onSubmit={() => create.mutate()} submitLabel={create.isPending ? 'Creating…' : 'Create key'} submitDisabled={!f.name || !f.scopes.length || create.isPending} error={create.error ? String((create.error as any).message) : null}>
          <Input id="k-name" label="Name" value={f.name} onChange={(v: string) => setF({ ...f, name: v })} placeholder="branch-portal-prod" />
          <Input id="k-sys" label="Calling system" value={f.systemName} onChange={(v: string) => setF({ ...f, systemName: v })} placeholder="Branch portal" />
          <fieldset><legend className="text-[12px] text-[#525252] mb-1.5">May call{f.specIds.length ? '' : ': rules, scorecards and models, unless you choose APIs'}</legend>
            <div className="max-h-[240px] overflow-y-auto">
              {choices.map(s => <label key={s.id} className="min-h-[40px] flex items-center gap-2 text-[14px] cursor-pointer"><input type="checkbox" checked={f.specIds.includes(s.id)} onChange={() => toggleSpec(s.id)} /><span className="min-w-0"><span className="block">{s.name}</span>{s.url && <span className="block font-mono text-[12px] text-[#525252] break-all">{s.url}</span>}</span></label>)}
              {!choices.length && <div className="h-10 flex items-center text-[14px] text-[#525252]">No APIs yet</div>}
            </div>
          </fieldset>
          <Input id="k-days" label="Ends after (days)" mono value={f.days} onChange={(v: string) => setF({ ...f, days: v })} placeholder="Never" />
          <MoreOptions>
            <Input id="k-rate" label="Calls per minute" mono value={f.rate} onChange={(v: string) => setF({ ...f, rate: v })} />
            <fieldset><legend className="text-[12px] text-[#525252] mb-1.5">Allowed to</legend>
              {SCOPES.map(sc => <label key={sc.id} className="h-10 flex items-center gap-2 text-[14px] cursor-pointer"><input type="checkbox" checked={f.scopes.includes(sc.id)} onChange={() => toggleScope(sc.id)} />{sc.label}<span className="ml-auto font-mono text-[12px] text-[#525252]">{sc.id}</span></label>)}
            </fieldset>
          </MoreOptions>
        </Modal>
      )}
      {listError && <div className="mb-4"><Notice kind="error">Couldn't load the keys: {String((listError as any).message)}</Notice></div>}
      <Table head={['Key', 'May call', 'Ends', 'Last used', 'On', ...(mayManage ? [''] : [])]} empty={!keys.length && isSuccess ? <Empty>{orgLevel ? 'No keys yet' : 'No keys for this project yet'}</Empty> : null}>
        {ordered.map(k => {
          const ends = endingOf(k.expiresAt); const apis = mayCall(k);
          return (
            <tr key={k.id}>
              <Td className="py-1.5 !whitespace-normal min-w-[200px]"><div className="font-semibold break-words">{k.name}</div><div className="text-[12px] text-[#525252]">{k.systemName || 'No system named'} · <span className="font-mono">{k.prefix}</span></div></Td>
              <Td className="py-1.5 max-w-[320px]"><div className="truncate" title={apis}>{apis}</div><div className="text-[12px] text-[#525252]" title={(k.scopes || []).join(', ') || undefined}>{limit(k.rateLimitPerMin ?? 0)}{(k.scopes || []).includes('read') ? ' · reads the rule list' : ''}</div></Td>
              <Td><span title={k.expiresAt ? fmtDay(k.expiresAt) : undefined}>{k.active !== false && (ends.state === 'over' || ends.state === 'soon') ? <Status tone={ends.state === 'over' ? 'fail' : 'attn'}>{ends.word}</Status> : ends.word}</span></Td>
              <Td><span title={k.lastUsedAt ? fmtDay(k.lastUsedAt) : undefined}>{timeAgo(k.lastUsedAt) || 'Never'}</span></Td>
              <Td><input type="checkbox" aria-label={`${k.name} on`} checked={k.active !== false} disabled={!mayManage} onChange={e => upd.mutate({ id: k.id, body: { active: e.target.checked } })} /></Td>
              {mayManage && <Td className="!px-2 w-12"><OverflowMenu small label={`More for ${k.name}`} items={[{ label: 'Replace', hidden: !!k.operationIds?.length, onClick: () => start(k) }, { label: 'Delete', danger: true, disabled: remove.isBusy(k), onClick: () => remove.request(k) }]} /></Td>}
            </tr>
          );
        })}
      </Table>
      {elsewhere > 0 && <div className="mt-4 text-[14px] text-[#525252]">{elsewhere} {keys.length ? 'more ' : ''}organization key{elsewhere === 1 ? '' : 's'} cannot call this project · <Link href="/settings/api-keys" className="text-[#0f62fe] hover:underline">Organization API keys</Link></div>}
      {remove.confirm}
    </div>
  );
}
