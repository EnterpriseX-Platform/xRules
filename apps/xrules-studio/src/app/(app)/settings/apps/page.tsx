'use client';
// Organization settings › Apps: which apps the launcher offers and which team rights open each one.
// Defaults come from lib/apps.ts; what is saved here overrides them for this tenant.
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, tenantApi } from '@/lib/api';
import { DEFAULT_APPS, type Need } from '@/lib/apps';
import { PageContent } from '@/components/layout/AppShell';
import { PageHead, Table, Td, Notice } from '@/components/pipeline/ui';
import { AppIcon } from '@/components/layout/AppIcon';
import { toastChanged } from '@/lib/listRemove';

const needText = (n: Need, adminOnly?: boolean) => adminOnly ? 'Admins only' : n.map(([a, acts]) => `${acts.join(' or ')} on ${a.replace(/_/g, ' ')}`).join('; or ');
const parse = (t: string): Need => t.split(';').map(x => x.trim()).filter(Boolean).map(x => { const [acts, area] = x.split(/\s+on\s+/); return [String(area || '').trim().replace(/\s+/g, '_'), String(acts || '').split(/\s+or\s+/).map(s => s.trim()).filter(Boolean)] as [string, string[]]; }).filter(([a, acts]) => a && acts.length);

export default function AppsSettings() {
  const qc = useQueryClient();
  const { data: t } = useQuery({ queryKey: ['tenant'], queryFn: tenantApi.current });
  const saved: Record<string, any> = (t as any)?.apps || {};
  const [draft, setDraft] = useState<Record<string, { hidden?: boolean; need?: string }>>({});
  const val = (id: string) => ({ hidden: draft[id]?.hidden ?? saved[id]?.hidden ?? false, need: draft[id]?.need ?? (saved[id]?.need ? needText(saved[id].need) : needText(DEFAULT_APPS.find(a => a.id === id)!.need, DEFAULT_APPS.find(a => a.id === id)!.adminOnly)) });
  const save = useMutation({ meta: { silent: true }, mutationFn: () => api.put('/tenant/apps', { apps: Object.fromEntries(DEFAULT_APPS.map(a => { const v = val(a.id); const def = needText(a.need, a.adminOnly); return [a.id, { hidden: v.hidden, ...(v.need !== def && !a.adminOnly ? { need: parse(v.need) } : {}) }]; })) }),
    onSuccess: () => { setDraft({}); qc.invalidateQueries({ queryKey: ['tenant'] }); toastChanged('Saved which apps each team sees', { href: window.location.pathname.replace(/\/settings\/apps$/, '') || '/', label: 'Open launcher' }); } });
  const dirty = Object.keys(draft).length > 0;
  return (
    <PageContent>
      <PageHead title="Apps" primary={<button type="button" data-kind="primary" disabled={!dirty || save.isPending} onClick={() => save.mutate()} className="h-9 rounded px-3.5 text-[13px] bg-[#0f62fe] text-white hover:bg-[#0353e9] disabled:opacity-40">Save</button>} />
      {save.error && <div className="mb-4"><Notice kind="error">{String((save.error as any).message)}</Notice></div>}
      <Table head={['App', 'Opens for teams with', 'Shown']} search={false}>
        {DEFAULT_APPS.map(a => { const v = val(a.id); return (
          <tr key={a.id}>
            <Td><span className="flex items-center gap-3"><AppIcon name={a.id} size={20} />{a.name}</span></Td>
            <Td className="!whitespace-normal w-[55%]">{a.adminOnly ? 'Admins only' : <input aria-label={`Rights that open ${a.name}`} value={v.need} onChange={e => setDraft(d => ({ ...d, [a.id]: { ...d[a.id], need: e.target.value } }))} className="w-full h-9 px-3 bg-[#f4f4f4] border-b border-[#8d8d8d] text-[14px] outline-none focus:outline focus:outline-2 focus:outline-[#0f62fe]" />}</Td>
            <Td><button type="button" role="switch" aria-checked={!v.hidden} aria-label={`Show ${a.name}`} onClick={() => setDraft(d => ({ ...d, [a.id]: { ...d[a.id], hidden: !v.hidden } }))} className="h-8 flex items-center gap-2 text-[14px]">
              <span aria-hidden className={`w-8 h-4 rounded-full relative ${!v.hidden ? 'bg-[#0f62fe]' : 'bg-[#8d8d8d]'}`}><span className={`absolute top-0.5 h-3 w-3 rounded-full bg-white ${!v.hidden ? 'left-[18px]' : 'left-0.5'}`} /></span>{v.hidden ? 'Hidden' : 'Shown'}</button></Td>
          </tr>); })}
      </Table>
    </PageContent>
  );
}
