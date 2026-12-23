'use client';
// Organization settings > Access model: the areas and actions the Teams grid shows. System areas/actions are used by
// every check, so only their label and description change. Custom areas hold chosen projects, products, flows
// or tags; custom actions map to capabilities the API checks (access.service capable()). Saved with the teams.
import { Suspense, useEffect, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { PageContent } from '@/components/layout/AppShell';
import { Btn, Input, Notice, Modal, Table, Tag, Td, fmtTime } from '@/components/pipeline/ui';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { OrgTabs } from '@/components/layout/OrgTabs';
import { Tick } from '@/components/settings/Tick';
import { api, tenantApi } from '@/lib/api';

type Members = { projects: string[]; products: string[]; topics: string[]; rules: string[]; flows: string[]; tags: string[] };
type Area = { key: string; label: string; description?: string; system?: boolean; base?: string; members?: Members };
type Action = { key: string; label: string; description?: string; system?: boolean; capabilities?: string[] };
type Model = { labels: Record<string, { label?: string; description?: string }>; areas: Area[]; actions: Action[]; removed: any[] };
const noMembers = (): Members => ({ projects: [], products: [], topics: [], rules: [], flows: [], tags: [] });
const keyOf = (v: string) => v.toLowerCase().trim().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40);

export default function Wrapper() { return <Suspense><AccessModelPage /></Suspense>; }

function AccessModelPage() {
  const qc = useQueryClient();
  const { data: t } = useQuery({ queryKey: ['tenant'], queryFn: tenantApi.current });
  const admin = !!t && (t.role === 'OWNER' || t.role === 'ADMIN');
  const { data, error } = useQuery({ queryKey: ['access'], queryFn: () => api.get<any>('/tenant/access') });
  const [m, setM] = useState<Model | null>(null);
  const [teams, setTeams] = useState<any[]>([]);
  const [saved, setSaved] = useState('');
  const [edit, setEdit] = useState<{ kind: 'area' | 'action'; item: any; isNew: boolean } | null>(null);
  const [del, setDel] = useState<{ kind: 'area' | 'action'; item: any; used: string[] } | null>(null);
  const load = (d: any) => { const mm: Model = { labels: d.model?.labels || {}, areas: d.model?.areas || [], actions: d.model?.actions || [], removed: d.model?.removed || [] }; setM(mm); setTeams(d.teams || []); setSaved(JSON.stringify({ mm, teams: d.teams || [] })); };
  useEffect(() => { if (data && !m) load(data); }, [data, m]);
  const save = useMutation({ mutationFn: () => api.post<any>('/tenant/access', { enabled: !!data.enabled, teams, model: m }),
    onSuccess: (out: any) => { qc.invalidateQueries({ queryKey: ['access'] }); qc.invalidateQueries({ queryKey: ['tenant'] }); load(out); } });
  if (!data || !m) return <PageContent><OrgTabs>{error && <Notice kind="error">{(error as any).message}</Notice>}</OrgTabs></PageContent>;
  const dirty = JSON.stringify({ mm: m, teams }) !== saved;
  const view = data.modelView || { areas: [], actions: [], capabilities: [] };
  const caps: { key: string; label: string }[] = view.capabilities || [];
  const res = data.resources || { projects: [], topics: [], flows: [] };
  const nameOf = (kind: string, id: string) => (kind === 'projects' ? res.projects : kind === 'topics' ? res.topics : kind === 'flows' ? res.flows : kind === 'rules' ? (res.rules || []) : []).find((x: any) => x.id === id)?.name || id;
  const sysAreas: Area[] = (view.areas || []).filter((a: Area) => a.system).map((a: Area) => ({ ...a, label: m.labels['area:' + a.key]?.label || a.label, description: m.labels['area:' + a.key]?.description ?? a.description }));
  const sysActions: Action[] = (view.actions || []).filter((a: Action) => a.system).map((a: Action) => ({ ...a, label: m.labels['action:' + a.key]?.label || a.label, description: m.labels['action:' + a.key]?.description ?? a.description }));
  const sysLabel = (k: string) => sysAreas.find(a => a.key === k)?.label || k;

  // usage from the current (unsaved) teams and areas
  const usage = (kind: 'area' | 'action', key: string) => {
    const out: string[] = [];
    for (const tm of teams) for (const [a, l] of Object.entries(tm.rights || {})) {
      if (kind === 'area' && a === key && (l as string[]).length) out.push(`${tm.name}: ${(l as string[]).join(', ')}`);
      if (kind === 'action' && (l as string[]).includes(key)) out.push(`${tm.name} on ${[...sysAreas, ...m.areas].find(x => x.key === a)?.label || a}`);
    }
    const ar = kind === 'area' ? m.areas.find(x => x.key === key) : null;
    if (ar?.members) for (const [k, v] of Object.entries(ar.members)) if (v.length) out.push(`Holds ${k === 'topics' ? 'product names' : k}: ${v.map(id => nameOf(k, id)).join(', ')}`);
    return out;
  };
  const remove = (kind: 'area' | 'action', key: string) => {
    if (kind === 'area') { setM({ ...m, areas: m.areas.filter(a => a.key !== key) }); setTeams(teams.map(tm => { const r = { ...tm.rights }; delete r[key]; return { ...tm, rights: r }; })); }
    else { setM({ ...m, actions: m.actions.filter(a => a.key !== key) }); setTeams(teams.map(tm => ({ ...tm, rights: Object.fromEntries(Object.entries(tm.rights || {}).map(([a, l]) => [a, (l as string[]).filter(x => x !== key)])) }))); }
    setDel(null);
  };
  const undo = (r: any) => {
    if (r.kind === 'area') setM({ ...m, areas: [...m.areas, r.item], removed: m.removed.filter(x => x !== r) });
    else setM({ ...m, actions: [...m.actions, r.item], removed: m.removed.filter(x => x !== r) });
    setTeams(teams.map(tm => {
      const got = r.rights?.[tm.id]; if (!got) return tm;
      const rights = { ...tm.rights };
      if (r.kind === 'area') rights[r.item.key] = got;
      else for (const a of got as string[]) rights[a] = Array.from(new Set([...(rights[a] || []), r.item.key]));
      return { ...tm, rights };
    }));
  };
  // removed in this session but not yet saved: undo straight from the previous state
  const savedModel: Model = JSON.parse(saved).mm;
  const pending = [
    ...savedModel.areas.filter(a => !m.areas.some(x => x.key === a.key)).map(a => ({ kind: 'area', item: a })),
    ...savedModel.actions.filter(a => !m.actions.some(x => x.key === a.key)).map(a => ({ kind: 'action', item: a })),
  ];
  const savedTeams: any[] = JSON.parse(saved).teams;
  const undoPending = (p: any) => {
    if (p.kind === 'area') setM({ ...m, areas: [...m.areas, p.item] }); else setM({ ...m, actions: [...m.actions, p.item] });
    setTeams(teams.map(tm => { const was = savedTeams.find(s => s.id === tm.id); if (!was) return tm; const rights = { ...tm.rights };
      if (p.kind === 'area') { if (was.rights?.[p.item.key]) rights[p.item.key] = was.rights[p.item.key]; }
      else for (const [a, l] of Object.entries(was.rights || {})) if ((l as string[]).includes(p.item.key)) rights[a] = Array.from(new Set([...(rights[a] || []), p.item.key]));
      return { ...tm, rights }; }));
  };
  const overlaps: string[] = [];
  for (const tm of teams) for (const [a, l] of Object.entries(tm.rights || {})) if ((l as string[]).includes('submit') && (l as string[]).includes('approve')) overlaps.push(`${tm.name} in ${[...sysAreas, ...m.areas].find(x => x.key === a)?.label || a}`);

  const holds = (a: Area) => {
    const mm = a.members || noMembers();
    const parts = [...mm.projects.map(id => nameOf('projects', id)), ...mm.products, ...mm.topics.map(id => nameOf('topics', id)), ...mm.rules.map(id => nameOf('rules', id)), ...mm.flows.map(id => nameOf('flows', id)), ...mm.tags.map(x => `tag ${x}`)];
    return parts.length ? parts.join(', ') : 'Nothing yet';
  };

  return (
    <PageContent>
      <OrgTabs title={t?.name}
        actions={admin && dirty && <><Tag tone="orange">Unsaved changes</Tag><Btn kind="ghost" disabled={save.isPending} onClick={() => { save.reset(); load({ ...data, model: JSON.parse(saved).mm, teams: JSON.parse(saved).teams }); }}>Undo changes</Btn></>}
        primary={admin && <Btn onClick={() => save.mutate()} disabled={!dirty || save.isPending}>{save.isPending ? 'Saving' : 'Save'}</Btn>}>
      {save.isError && <div className="mb-3"><Notice kind="error">{(save.error as any)?.message || 'Not saved'}</Notice></div>}
      {save.isSuccess && !dirty && <div className="mb-3"><Notice kind="success">Saved</Notice></div>}
      {overlaps.length > 0 && <div className="mb-3"><Notice kind="warning">Submit and approve in the same team: {overlaps.join('; ')}. One person could approve their own change; the no-self-approval rule still blocks it.</Notice></div>}

      <div className="space-y-8">
        <section>
          <div className="flex items-center justify-between gap-3 mb-2"><h2 className="text-[16px] text-[#161616]">Areas</h2>{admin && <Btn kind="ghost" onClick={() => setEdit({ kind: 'area', isNew: true, item: { key: '', label: '', description: '', base: 'products', members: noMembers() } })}>Add area</Btn>}</div>
          <Rows kind="area" rows={[...sysAreas, ...m.areas.map(a => ({ ...a, system: false }))]} admin={admin}
            detail={(a: Area) => a.system ? '' : `In place of ${sysLabel(a.base || 'products')} · ${holds(a)}`}
            onEdit={a => setEdit({ kind: 'area', isNew: false, item: { ...a, members: a.members || noMembers() } })}
            onRemove={a => setDel({ kind: 'area', item: a, used: usage('area', a.key) })} />
        </section>
        <section>
          <div className="flex items-center justify-between gap-3 mb-2"><h2 className="text-[16px] text-[#161616]">Actions</h2>{admin && <Btn kind="ghost" onClick={() => setEdit({ kind: 'action', isNew: true, item: { key: '', label: '', description: '', capabilities: [] } })}>Add action</Btn>}</div>
          <Rows kind="action" rows={[...sysActions, ...m.actions.map(a => ({ ...a, system: false }))]} admin={admin}
            detail={(a: Action) => a.system ? '' : (a.capabilities || []).map(c => caps.find(x => x.key === c)?.label || c).join(', ')}
            onEdit={a => setEdit({ kind: 'action', isNew: false, item: { ...a } })}
            onRemove={a => setDel({ kind: 'action', item: a, used: usage('action', a.key) })} />
        </section>
        {(pending.length > 0 || m.removed.length > 0) && (
          <section>
            <h2 className="text-[16px] text-[#161616] mb-2">Removed</h2>
            <Table search={false} head={[{ label: 'Label', width: '200px' }, 'Type', '']}>
              {[...pending.map((p: any) => (
                <tr key={`p-${p.kind}-${p.item.key}`}>
                  <Td className="text-[#6f6f6f] line-through">{p.item.label}</Td><Td className="text-[#6f6f6f]">{p.kind === 'area' ? 'Area' : 'Action'} · not saved yet</Td>
                  <Td className="text-right">{admin && <button type="button" className="h-8 px-3 text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => undoPending(p)}>Undo</button>}</Td>
                </tr>
              )), ...m.removed.slice().reverse().map((r: any) => (
                <tr key={`r-${r.kind}-${r.item.key}-${r.removedAt}`}>
                  <Td className="text-[#6f6f6f] line-through">{r.item.label}</Td><Td className="text-[#6f6f6f]">{r.kind === 'area' ? 'Area' : 'Action'} · removed {fmtTime(r.removedAt)} by {r.removedBy}</Td>
                  <Td className="text-right">{admin && !(r.kind === 'area' ? m.areas : m.actions).some(x => x.key === r.item.key) && <button type="button" className="h-8 px-3 text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => undo(r)}>Undo</button>}</Td>
                </tr>
              ))]}
            </Table>
          </section>
        )}
      </div>

      {edit && <Editor edit={edit} caps={caps} sysAreas={sysAreas} res={res} products={(data.products || []).map((p: any) => p.name)} nameOf={nameOf}
        taken={[...sysAreas, ...m.areas, ...sysActions, ...m.actions].map(x => x.key)}
        onClose={() => setEdit(null)}
        onDone={(item: any) => {
          const { kind, isNew } = edit;
          if (item.system) setM({ ...m, labels: { ...m.labels, [`${kind}:${item.key}`]: { label: item.label, description: item.description } } });
          else if (kind === 'area') {
            setM({ ...m, areas: isNew ? [...m.areas, item] : m.areas.map(a => a.key === item.key ? item : a) });
            // a new area starts with the rights each team has on the area it replaces
            if (isNew) setTeams(teams.map(tm => ({ ...tm, rights: { ...tm.rights, [item.key]: [...(tm.rights?.[item.base] || [])] } })));
          } else setM({ ...m, actions: isNew ? [...m.actions, item] : m.actions.map(a => a.key === item.key ? item : a) });
          setEdit(null);
        }} />}
      {del && (
        <Modal title={`Remove ${del.item.label}?`} danger submitLabel="Remove" onClose={() => setDel(null)} onSubmit={() => remove(del.kind, del.item.key)}>
          {del.used.length ? <>
            <div>In use:</div>
            <ul className="space-y-1">{del.used.map(u => <li key={u} className="text-[#525252]">{u}</li>)}</ul>
            <div>{del.kind === 'area' ? 'What it holds goes back to the built-in area and these team rights are dropped.' : 'These team rights are dropped and what it allows is checked by the built-in actions again.'}</div>
          </> : <div>Not used by any team.</div>}
        </Modal>
      )}
      </OrgTabs>
    </PageContent>
  );
}

function Rows({ rows, admin, detail, onEdit, onRemove, kind }: { kind: string; rows: any[]; admin: boolean; detail: (r: any) => string; onEdit: (r: any) => void; onRemove: (r: any) => void }) {
  return (
    <div data-testid={`model-${kind}s`}>
      <Table search={false} head={[{ label: kind === 'area' ? 'Area' : 'Action', width: '220px' }, 'What it covers', { label: '', width: '170px' }]}>
        {rows.map(r => { const more = detail(r); return (
          <tr key={r.key}>
            <Td>{r.label}<div className="text-[12px] leading-4 text-[#6f6f6f]"><span className="font-mono">{r.key}</span>{r.system ? ' · built in' : ''}</div></Td>
            <Td className="!whitespace-normal min-w-[240px] py-1.5 text-[#525252]">{r.description}{more && <div className="max-w-[340px] break-words text-[#161616]">{more}</div>}</Td>
            <Td className="text-right">
              {admin && <button type="button" aria-label={`Edit ${r.label}`} className="h-8 px-3 text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => onEdit(r)}>Edit</button>}
              {admin && !r.system && <button type="button" aria-label={`Remove ${r.label}`} className="h-8 px-3 text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => onRemove(r)}>Remove</button>}
            </Td>
          </tr>); })}
      </Table>
    </div>
  );
}

function Editor({ edit, caps, sysAreas, res, products, nameOf, taken, onClose, onDone }: any) {
  const [it, setIt] = useState<any>(edit.item);
  const [tag, setTag] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const area = edit.kind === 'area';
  const mem: Members = it.members || noMembers();
  const setMem = (k: keyof Members, v: string[]) => setIt({ ...it, members: { ...mem, [k]: v } });
  const add = (k: keyof Members, v: string) => { if (v && !mem[k].includes(v)) setMem(k, [...mem[k], v]); };
  const chips = (k: keyof Members) => mem[k].map(v => (
    <span key={v} className="h-8 pl-3 flex items-center gap-1 border border-[#e0e0e0] text-[14px]">
      {k === 'products' || k === 'tags' ? v : nameOf(k, v)}
      <button type="button" aria-label={`Remove ${v}`} className="h-8 w-8 flex items-center justify-center hover:bg-[#e8e8e8]" onClick={() => setMem(k, mem[k].filter(x => x !== v))}><X className="h-4 w-4" /></button>
    </span>
  ));
  const submit = () => {
    const key = edit.isNew ? keyOf(it.key || it.label) : it.key;
    if (!it.label.trim()) return setErr('Give it a label');
    if (edit.isNew && (!key || taken.includes(key))) return setErr(key ? `The key ${key} is taken` : 'Give it a key');
    if (!area && !it.system && !(it.capabilities || []).length) return setErr('Choose at least one capability');
    const { _keyTouched, ...rest } = it;
    onDone({ ...rest, key, label: rest.label.trim(), description: (rest.description || '').trim() });
  };
  const pick = (k: keyof Members, label: string, opts: { value: string; label: string; hint?: string }[]) => (
    <div>
      <div className="text-[12px] text-[#525252] mb-1.5">{label}</div>
      <div className="flex flex-wrap gap-2 mb-2">{chips(k)}</div>
      <div className="max-w-[360px]"><Dropdown id={`am-${k}`} placeholder={`Add ${label.toLowerCase().replace(/s$/, '')}`} value="" options={opts.filter(o => !mem[k].includes(o.value))} onChange={v => add(k, v)} /></div>
    </div>
  );
  const proj = (id: string) => res.projects.find((p: any) => p.id === id)?.name;
  return (
    <Modal title={edit.isNew ? (area ? 'Add area' : 'Add action') : `Edit ${it.label}`} wide onClose={onClose} onSubmit={submit} submitLabel={edit.isNew ? (area ? 'Add area' : 'Add action') : 'Change'} error={err}>
      <div className="grid md:grid-cols-2 gap-3">
        <Input label="Label" id="am-label" value={it.label} onChange={(v: string) => setIt({ ...it, label: v, ...(edit.isNew && !it._keyTouched ? { key: keyOf(v) } : {}) })} />
        {edit.isNew ? <Input label="Key" id="am-key" mono value={it.key} onChange={(v: string) => setIt({ ...it, key: v, _keyTouched: true })} />
          : <div><div className="text-[12px] text-[#525252] mb-1.5">Key</div><div className="h-10 flex items-center font-mono text-[13px]">{it.key}{it.system ? ' · built in' : ''}</div></div>}
      </div>
      <Input label="Description" id="am-desc" value={it.description || ''} onChange={(v: string) => setIt({ ...it, description: v })} />
      {area && !it.system && <>
        <div className="max-w-[360px]">
          <div className="text-[12px] text-[#525252] mb-1.5">In place of</div>
          <Dropdown id="am-base" value={it.base} options={sysAreas.filter((a: any) => ['models', 'shared_rules', 'products', 'integration'].includes(a.key)).map((a: any) => ({ value: a.key, label: a.label }))} onChange={v => setIt({ ...it, base: v })} />
        </div>
        {pick('products', 'Products', products.map((p: string) => ({ value: p, label: p })))}
        {pick('projects', 'Projects', res.projects.map((p: any) => ({ value: p.id, label: p.name })))}
        {pick('topics', 'Product names', res.topics.map((p: any) => ({ value: p.id, label: p.name, hint: proj(p.projectId) })))}
        {pick('rules', 'Rules', (res.rules || []).map((p: any) => ({ value: p.id, label: p.name, hint: proj(p.projectId) })))}
        {pick('flows', 'Flows', res.flows.map((p: any) => ({ value: p.id, label: p.name, hint: proj(p.projectId) })))}
        <div>
          <div className="text-[12px] text-[#525252] mb-1.5">Tags</div>
          <div className="flex flex-wrap gap-2 mb-2">{chips('tags')}</div>
          <div className="flex items-end gap-2 max-w-[480px]" onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); add('tags', tag.trim()); setTag(''); } }}>
            <Input label="Tag" id="am-tag" value={tag} onChange={setTag} className="flex-1" />
            <Btn kind="tertiary" disabled={!tag.trim()} onClick={() => { add('tags', tag.trim()); setTag(''); }}>Add tag</Btn>
          </div>
        </div>
      </>}
      {!area && !it.system && (
        <div>
          <div className="text-[12px] text-[#525252] mb-1.5">Capabilities</div>
          {caps.map((c: any) => (
            <div key={c.key} className="flex items-center gap-1 text-[14px]">
              <Tick checked={(it.capabilities || []).includes(c.key)} label={c.label} onChange={() => setIt({ ...it, capabilities: (it.capabilities || []).includes(c.key) ? it.capabilities.filter((x: string) => x !== c.key) : [...(it.capabilities || []), c.key] })} />
              {c.label}
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}
