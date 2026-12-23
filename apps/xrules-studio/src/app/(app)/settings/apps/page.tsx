'use client';
// Organization settings › Apps: which apps the launcher offers, who sees each one, and which team rights open it.
// Defaults come from lib/apps.ts; what is saved here overrides them for this tenant.
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, tenantApi } from '@/lib/api';
import { DEFAULT_APPS, type Need } from '@/lib/apps';
import { withDataRights } from '@/lib/people-here';
import { PageContent } from '@/components/layout/AppShell';
import { PageHead, Table, Td, Notice, Btn, Modal } from '@/components/pipeline/ui';
import { Switch } from '@/components/SafetyConfirm';
import { Tick } from '@/components/settings/Tick';
import { AppIcon } from '@/components/layout/AppIcon';
import { toastChanged } from '@/lib/listRemove';

type Named = { key: string; label: string };
/** One line per area, so two ways of writing the same rights are the same. */
const tidy = (n: Need): Need => {
  const m = new Map<string, string[]>();
  for (const [a, acts] of n) m.set(a, Array.from(new Set([...(m.get(a) || []), ...acts])));
  return Array.from(m).filter(([, acts]) => acts.length);
};
const same = (a: Need, b: Need) => { const flat = (n: Need) => tidy(n).flatMap(([k, acts]) => acts.map(x => `${k}:${x}`)).sort().join('|'); return flat(a) === flat(b); };

export default function AppsSettings() {
  const qc = useQueryClient();
  const { data: t, error } = useQuery({ queryKey: ['tenant'], queryFn: tenantApi.current });
  const { data: access } = useQuery({ queryKey: ['access'], queryFn: () => api.get<any>('/tenant/access') });
  const saved: Record<string, { hidden?: boolean; need?: Need }> = (t as any)?.apps || {};
  const [draft, setDraft] = useState<Record<string, { hidden?: boolean; need?: Need }>>({});
  const [edit, setEdit] = useState<{ id: string; need: Need } | null>(null);
  const val = (id: string) => ({ hidden: draft[id]?.hidden ?? saved[id]?.hidden ?? false, need: draft[id]?.need ?? saved[id]?.need ?? DEFAULT_APPS.find(a => a.id === id)!.need });
  const save = useMutation({ meta: { silent: true }, mutationFn: () => api.put('/tenant/apps', { apps: Object.fromEntries(DEFAULT_APPS.map(a => { const v = val(a.id); return [a.id, { hidden: v.hidden, ...(!a.adminOnly && !same(v.need, a.need) ? { need: tidy(v.need) } : {}) }]; })) }),
    onSuccess: () => { setDraft({}); qc.invalidateQueries({ queryKey: ['tenant'] }); toastChanged('Saved which apps each team sees', { href: window.location.pathname.replace(/\/settings\/apps$/, '') || '/', label: 'Open launcher' }); } });
  const dirty = Object.keys(draft).length > 0;
  const areas: Named[] = access?.modelView?.areas || []; const actions: Named[] = access?.modelView?.actions || [];
  const label = (list: Named[], key: string) => list.find(x => x.key === key)?.label || key.replace(/_/g, ' ');
  const words = (n: Need) => tidy(n).map(([a, acts]) => `${label(areas, a)}: ${acts.map(x => label(actions, x).toLowerCase()).join(' or ')}`).join(', or ');
  const who = (n: Need) => {
    if (!access) return '';
    if (!access.enabled) return 'People whose role gives the rights';
    const names = ((access.teams || []) as any[]).filter(x => { const r = withDataRights(x.rights); return n.some(([a, acts]) => acts.some(k => r[a]?.includes(k))); }).map(x => x.name);
    return names.length ? names.join(', ') : 'Only administrators';
  };
  const has = (n: Need, a: string, k: string) => n.some(([x, acts]) => x === a && acts.includes(k));
  const flip = (n: Need, a: string, k: string): Need => has(n, a, k) ? tidy(n).map(([x, acts]): [string, string[]] => [x, x === a ? acts.filter(y => y !== k) : acts]).filter(([, acts]) => acts.length) : tidy([...n, [a, [k]]]);
  const app = edit && DEFAULT_APPS.find(a => a.id === edit.id);
  return (
    <PageContent>
      <PageHead title="Apps" actions={dirty && <Btn kind="ghost" disabled={save.isPending} onClick={() => { save.reset(); setDraft({}); }}>Undo changes</Btn>}
        primary={<Btn disabled={!t || !dirty || save.isPending} onClick={() => save.mutate()}>{save.isPending ? 'Saving' : 'Save'}</Btn>} />
      {(error || save.error) && <div className="mb-4"><Notice kind="error">{String(((error || save.error) as any).message)}</Notice></div>}
      {t && <Table head={['App', 'Who sees it', { label: 'Shown', width: '140px' }, { label: '', width: '150px' }]} search={false}>
        {DEFAULT_APPS.map(a => { const v = val(a.id); const seen = v.hidden ? 'Nobody' : a.adminOnly ? 'Only administrators' : who(v.need); const need = a.adminOnly ? '' : words(v.need); return (
          <tr key={a.id}>
            <Td><span className="flex items-center gap-3"><AppIcon name={a.id} size={20} />{a.name}</span></Td>
            <Td className="max-w-[420px]"><div className="whitespace-normal break-words">{seen}</div>{need && <div className="truncate text-[12px] leading-4 text-[#6f6f6f]" title={need}>{need}</div>}</Td>
            <Td><span className="flex items-center gap-2"><Switch label={`Show ${a.name}`} on={!v.hidden} onClick={() => setDraft(d => ({ ...d, [a.id]: { ...d[a.id], hidden: !v.hidden } }))} />{v.hidden ? 'Hidden' : 'Shown'}</span></Td>
            <Td className="text-right">{!a.adminOnly && <Btn kind="ghost" className="ml-auto" disabled={!access} onClick={() => setEdit({ id: a.id, need: tidy(v.need) })}>Change rights</Btn>}</Td>
          </tr>); })}
      </Table>}
      {edit && app && (
        <Modal title={`Who sees ${app.name}`} wide submitLabel="Change" onClose={() => setEdit(null)} onSubmit={() => { setDraft(d => ({ ...d, [edit.id]: { ...d[edit.id], need: edit.need } })); setEdit(null); }}>
          <p>Teams with any of the ticked rights see it: {who(edit.need)}</p>
          <div className="divide-y divide-[#e0e0e0]">
            {areas.map(ar => (
              <div key={ar.key} className="grid gap-x-3 py-1 sm:grid-cols-[140px_minmax(0,1fr)]">
                <div className="text-[14px] leading-8 text-[#161616]">{ar.label}</div>
                <div className="flex flex-wrap gap-x-3">{actions.map(k => (
                  <span key={k.key} className="inline-flex items-center text-[13px]"><Tick checked={has(edit.need, ar.key, k.key)} label={`${ar.label}: ${k.label}`} onChange={() => setEdit({ ...edit, need: flip(edit.need, ar.key, k.key) })} />{k.label}</span>
                ))}</div>
              </div>
            ))}
          </div>
          {!same(edit.need, app.need) && <Btn kind="ghost" onClick={() => setEdit({ ...edit, need: tidy(app.need) })}>Use the usual rights</Btn>}
        </Modal>
      )}
    </PageContent>
  );
}
