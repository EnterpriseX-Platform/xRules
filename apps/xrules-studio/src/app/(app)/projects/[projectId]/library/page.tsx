'use client';
import { Empty, OverflowMenu, PassCount, Status } from '@/components/ui/frame';
import { EnvLine } from '@/components/DraftLine';
// Shared rules: decisions and calculations products share, each with how many products use it and whether a change waits.
// Opening one shows what that change does to each product (tests and cases per product) before approval.
import { useState } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { RunsAgain } from '@/components/GoLive';
import { api } from '@/lib/api';
import { PageHead, Btn, Input, Modal, Table, Td } from '@/components/pipeline/ui';
import { useCan } from '@/lib/perms';
import { moreHidden } from '@/lib/pick';
import { MODES } from '@/components/topic/Library';
import { kindName } from '@/lib/kinds';

// a case value as people read it: Refer, 0.58, — (a value stored as JSON text is unwrapped, never shown with quotes)
const plain = (x: any): string => { let v = x; if (typeof v === 'string') { try { const p = JSON.parse(v); if (p === null || typeof p !== 'object') v = p; } catch {} } return v === undefined || v === null || v === '' ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v); };

const MODE: Record<string, string> = Object.fromEntries(MODES.map(m => [m.v, m.short]));
const how = (u: any) => [MODE[u.mode], u.mode !== 'own' && (u.pin === 'latest' ? 'latest' : `stays on v${u.pin}`), u.changes && (u.changes.off || u.changes.added) ? `${u.changes.off} off · ${u.changes.added} added here` : ''].filter(Boolean).join(' · ');
/** The products behind the number, and how many of them stay on an older version. */
const uses = (it: any) => {
  const n = new Set((it.users as any[]).map(u => u.product || u.topic)).size; const old = (it.users as any[]).filter(u => u.behind).length;
  return { text: n ? [`${n} product${n === 1 ? '' : 's'}`, moreHidden(it.usersHidden, n)].filter(Boolean).join(', ') : moreHidden(it.usersHidden, 0) || 'No product uses it',
    old: old ? `${old} on an older version` : '', names: (it.users as any[]).map(u => `${u.product || u.topic}: ${how(u)}`).join('\n') || undefined };
};
const stateOf = (it: any) => (it.reviewState === 'PENDING' ? <Status tone="attn">Waiting for approval</Status> : it.status === 'published' ? <Status tone="pass">Approved</Status> : <Status tone="draft">{it.latest ? 'Changed, not approved' : 'Not approved yet'}</Status>);
const H = ({ children }: { children: React.ReactNode }) => <h3 className="m-0 mb-2 text-[14px] font-semibold text-[#161616]">{children}</h3>;

export default function LibraryPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const sp = useSearchParams(); const router = useRouter(); const can = useCan({ projectId }); const mayShare = can('shared_rules'); const qc = useQueryClient();
  const open = sp?.get('item') || null;
  const pick = (id: string | null) => router.replace(id ? `/p/${projectId}/library?item=${id}` : `/p/${projectId}/library`, { scroll: false });
  const { data: items = [], isFetched, error } = useQuery({ queryKey: ['library', projectId], queryFn: () => api.get<any[]>(`/platform/library?project_id=${projectId}`) });
  const { data: sug } = useQuery({ queryKey: ['library-dups', projectId], queryFn: () => api.get<any>(`/platform/library/duplicates?project_id=${projectId}`), enabled: mayShare });
  const refresh = () => { qc.invalidateQueries({ queryKey: ['library', projectId] }); qc.invalidateQueries({ queryKey: ['library-dups', projectId] }); };
  const move = useMutation({ meta: { failLabel: "Couldn't share the rule" }, mutationFn: (ids: string[]) => api.post<any>('/platform/library/move', { ruleIds: ids }), onSuccess: (r: any) => { refresh(); pick(r.itemId); } });
  // the chosen rule puts its one main button (Send for approval) in the head
  const [headSlot, setHeadSlot] = useState<HTMLElement | null>(null);
  const [pair, setPair] = useState<any>(null); const [pname, setPname] = useState('');
  const makePair = useMutation({ meta: { silent: true }, mutationFn: () => api.post('/platform/settings-table/make-pair', { ...pair, name: pname.trim() }), onSuccess: () => { setPair(null); refresh(); } });
  // a shared rule whose team is another one is there by its name, for a step to use; here it is only counted
  const list = (items as any[]).filter(i => i.canView !== false); const hidden = items.length - list.length;

  return (
    <div className="page-pad">
      <PageHead title="Shared rules" sub={<EnvLine projectId={projectId} />} primary={open ? <span ref={setHeadSlot} className="flex" /> : undefined} />
      <div className={`grid gap-6 items-start ${open ? 'xl:grid-cols-[420px_minmax(0,1fr)]' : ''}`}>
        <section className="min-w-0">
          <Table head={open ? ['Rule', { label: 'Status', width: '190px' }] : ['Rule', { label: 'Used by', width: '26%' }, { label: 'Status', width: '210px' }, { label: 'Version', width: '90px', right: true }]}
            empty={items.length ? null : !isFetched || error ? null : <Empty action={can('products', 'view') && <Link href={`/p/${projectId}/topics`} className="h-9 rounded px-3.5 inline-flex items-center text-[13px] whitespace-nowrap border border-[#c6c6c6] bg-white text-[#0f62fe] hover:bg-[#f4f4f4] hover:no-underline">Open products</Link>}>No shared rules yet. Open a rule in a product and choose Make it a shared rule.</Empty>}>
            {list.map(it => { const u = uses(it); return (
              <tr key={it.id} onClick={() => pick(it.id)} className={`cursor-pointer ${open === it.id ? 'bg-[#edf5ff]' : 'hover:bg-[#f4f4f4]'}`}>
                <Td className="!whitespace-normal py-2 break-words"><button type="button" aria-current={open === it.id || undefined} onClick={e => { e.stopPropagation(); pick(it.id); }} className="text-left text-[14px] text-[#0f62fe] hover:underline">{it.name}</button>
                  <span className="block text-[13px] text-[#525252]">{kindName(it.type)} · {it.lines} line{it.lines === 1 ? '' : 's'}</span></Td>
                {!open && <Td className="!whitespace-normal py-2"><span title={u.names}>{u.text}</span>{u.old && <span className="block text-[13px] text-[#525252]">{u.old}</span>}</Td>}
                <Td className={open ? '!whitespace-normal' : ''}>{stateOf(it)}</Td>
                {!open && <Td className="text-right">v{it.latest ?? it.version}</Td>}
              </tr>); })}
          </Table>
          {hidden > 0 && <div className="px-4 py-3 text-[14px] text-[#525252]">{moreHidden(hidden, list.length)}</div>}
        </section>
        {open && <Ripple projectId={projectId} id={open} canWrite={can('shared_rules', 'edit', { ruleId: open })} canSubmit={can('shared_rules', 'submit', { ruleId: open })} headSlot={headSlot} users={list.find(i => i.id === open)?.users || []} onClose={() => pick(null)} />}
      </div>

      {mayShare && sug && (sug.moves.length > 0 || sug.settings.length > 0) && (
        <section className="mt-8">
          <h2 className="text-[16px] text-[#161616] mb-2">Suggestions</h2>
          <div className="list-box">
            {sug.moves.map((m: any) => (
              <div key={m.a.ruleId + m.b.ruleId} className="flex flex-wrap items-center gap-x-6 gap-y-1 px-4 py-3 border-b border-[#e0e0e0] last:border-b-0">
                <span className="flex-1 min-w-[260px] text-[14px]"><b className="font-semibold">{m.a.product}</b> {m.a.name} and <b className="font-semibold">{m.b.product}</b> {m.b.name} hold {m.equal} equal line{m.equal === 1 ? '' : 's'}</span>
                <Btn kind="tertiary" disabled={move.isPending} onClick={() => move.mutate([m.a.ruleId, m.b.ruleId])}>Make it a shared rule</Btn>
              </div>))}
            {sug.settings.map((s: any, i: number) => (
              <div key={i} className="flex flex-wrap items-center gap-x-6 gap-y-1 px-4 py-3 border-b border-[#e0e0e0] last:border-b-0">
                <span className="flex-1 min-w-[260px] text-[14px]">Same line, one number differs: <b className="font-semibold">{s.a.product}</b> {s.a.value} · <b className="font-semibold">{s.b.product}</b> {s.b.value}<span className="block text-[12px] text-[#525252] truncate">{s.a.name} · {s.label ? `${s.label} = ` : ''}{s.a.text}</span></span>
                {can('products') && <Btn kind="tertiary" onClick={() => { setPname(''); setPair(s); }}>Make it a setting</Btn>}
              </div>))}
          </div>
        </section>)}

      {pair && <Modal title="Make it a setting" onClose={() => setPair(null)} onSubmit={() => makePair.mutate()} submitLabel={makePair.isPending ? 'Making' : 'Make it a setting'} submitDisabled={!pname.trim() || makePair.isPending} error={makePair.error ? String((makePair.error as any).message) : null}>
        <div className="text-[14px]">{pair.a.product} keeps {pair.a.value}, {pair.b.product} keeps {pair.b.value}; both lines read the setting</div>
        <Input id="mp-name" label="Setting name" value={pname} onChange={setPname} placeholder="min RI" />
      </Modal>}
    </div>
  );
}

/** What approving this item's change does to each product that uses it. */
function Ripple({ projectId, id, canWrite, canSubmit, headSlot, users, onClose }: { projectId: string; id: string; /** the products that use it, with how */ users: any[]; canWrite: boolean; canSubmit: boolean; /** the place in the page's head for Submit */ headSlot: HTMLElement | null; onClose: () => void }) {
  const qc = useQueryClient();
  const mayOpen = useCan({ projectId }); const productLink = (p: any, cls = '') => (p.topicId && mayOpen('products', 'view', { product: p.product, topicId: p.topicId }) ? <Link href={`/p/${projectId}/topics/${p.topicId}`} className={cls}>{p.product}</Link> : <span className={cls}>{p.product}</span>);
  const { data: r, error, isFetching } = useQuery({ queryKey: ['library-ripple', id], queryFn: () => api.get<any>(`/platform/library/${id}/ripple`) });
  const ask = useMutation({ meta: { failLabel: "Couldn't request approval" }, mutationFn: () => api.post('/platform/reviews', { targetType: 'rule', targetId: id, evidence: { ripple: r } }), onSuccess: () => { qc.invalidateQueries({ queryKey: ['library-ripple', id] }); qc.invalidateQueries({ queryKey: ['library', projectId] }); } });
  const [naming, setNaming] = useState<string | null>(null);
  const rename = useMutation({ meta: { failLabel: "Couldn't rename" }, mutationFn: (name: string) => api.post(`/platform/library/${id}/rename`, { name }), onSuccess: () => { setNaming(null); qc.invalidateQueries({ queryKey: ['library-ripple', id] }); qc.invalidateQueries({ queryKey: ['library', projectId] }); } });
  if (error && !r) return <section className="list-box px-4 py-3 flex items-center gap-4 text-[14px] text-[#161616]"><span className="flex-1">{String((error as any).message)}</span><button type="button" onClick={onClose} className="h-8 px-2 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8]">Close</button></section>;
  if (!r) return <section className="list-box px-4 py-5 text-[14px] text-[#6f6f6f]">Running each product's test cases</section>;
  const howOf = (p: any) => { const u = users.find(x => x.ruleId === p.ruleId); return u ? how(u) : MODE[p.mode]; };
  const affected = r.products.filter((p: any) => p.affected); const stays = r.products.filter((p: any) => !p.affected);
  return (
    <section className="list-box min-w-0">
      <div className="px-4 py-4 flex items-start gap-3 border-b border-[#e0e0e0]">
        <div className="flex-1 min-w-0"><div className="text-[13px] text-[#525252]">Shared rule</div>{naming === null
            ? <h2 className="m-0 text-[18px] leading-8 font-semibold text-[#161616]">{r.name}</h2>
            : <form className="flex items-center gap-2" onSubmit={e => { e.preventDefault(); if (naming.trim()) rename.mutate(naming.trim()); }}>
                <input autoFocus aria-label="Shared rule name" value={naming} onChange={e => setNaming(e.target.value)} onKeyDown={e => { if (e.key === 'Escape') setNaming(null); }} className="h-10 px-3 text-[18px] border-b border-[#8d8d8d] bg-[#f4f4f4] min-w-0 flex-1 outline-none focus:border-[#0f62fe]" />
                <Btn type="submit" kind="tertiary" disabled={rename.isPending || !naming.trim()}>Save</Btn>
                <Btn type="button" kind="ghost" onClick={() => setNaming(null)}>Cancel</Btn>
              </form>}
          <div className="text-[13px] text-[#525252] mt-1">{r.latest ? `v${r.latest} approved` : 'not approved yet'}{r.changed ? ` · v${r.draftVersion} changed: ${r.lines.live} to ${r.lines.draft} lines` : ' · no change waiting'}{r.reviewState === 'PENDING' ? ' · waiting for approval' : ''}</div></div>
        <Link href={`/p/${projectId}/rules/${id}`} className="h-8 px-2 flex items-center text-[14px]">{canWrite ? 'Edit' : 'Open'}</Link>
        {canWrite && naming === null && <OverflowMenu small items={[{ label: 'Rename', onClick: () => setNaming(r.name) }]} />}
        <button type="button" onClick={onClose} className="h-8 px-2 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8]">Close</button>
      </div>
      <div className="px-4 py-5 space-y-6">
        <div><H>{r.changed ? 'Changes for' : 'Used by'}</H>
          {affected.map((p: any) => (
            <div key={p.ruleId} className="border-b border-[#e0e0e0] py-3">
              <div className="flex flex-wrap items-baseline gap-x-4">{productLink(p, 'text-[15px]')}<span className="text-[13px] text-[#525252]">{[p.topic, howOf(p)].filter(Boolean).join(' · ')}</span><span className="flex-1" />
                {p.tests && (p.tests.total ? <span className="text-[14px] tabular-nums"><PassCount pass={p.tests.pass} total={p.tests.total} />{r.changed && p.tests.passBefore !== p.tests.pass ? ` (was ${p.tests.passBefore})` : ''}</span> : <span className="text-[14px] text-[#6f6f6f]">no test cases</span>)}</div>
              {r.changed && <div className="text-[13px] text-[#525252] mt-0.5">{p.lines.before} to {p.lines.after} lines · {p.cases?.length ? `${p.cases.length} case${p.cases.length === 1 ? '' : 's'} change` : 'no case changes'}</div>}
              {(p.cases || []).map((c: any) => (
                <div key={c.name} className="grid grid-cols-[minmax(0,1fr)_auto] gap-3 text-[13px] mt-1 pl-3 border-l border-[#e0e0e0]">
                  <span className="min-w-0"><span className="text-[#161616]">{c.name}</span> <span className="text-[#525252]">{Object.entries(c.result || {}).map(([k, v]) => `${k}: ${plain(c.was?.[k])} to ${plain(v)}`).filter((_, i) => i < 3).join(' · ')}</span></span>
                  <span className={c.pass ? 'text-[#198038]' : 'text-[#da1e28]'}>{c.pass ? 'pass' : 'fail'}{c.wasPass !== null && c.wasPass !== c.pass ? ` (was ${c.wasPass ? 'pass' : 'fail'})` : ''}</span>
                </div>))}
            </div>))}
          {!affected.length && <div className="text-[14px] text-[#6f6f6f]">No product follows the latest version</div>}
        </div>
        <div><H>Not changed</H>
          {stays.map((p: any) => <div key={p.ruleId} className="text-[14px] py-1">{productLink(p)} <span className="text-[#525252]">· {p.why}</span></div>)}
          {r.notChanged.map((n: string) => <div key={n} className="text-[14px] py-1">{n} <span className="text-[#525252]">· does not use it</span></div>)}
          {!stays.length && !r.notChanged.length && <div className="text-[14px] text-[#6f6f6f]">Every product takes the change</div>}
        </div>
        {canSubmit && r.changed && r.reviewState !== 'PENDING' && <><RunsAgain targetType="rule" targetId={id} />{headSlot && createPortal(<Btn disabled={ask.isPending || isFetching} onClick={() => ask.mutate()}>Send for approval</Btn>, headSlot)}</>}
        {r.reviewState === 'PENDING' && <Link href={`/p/${projectId}/approvals${r.reviewId ? `?review=${r.reviewId}` : ''}`} className="text-[14px]">Open in Approvals</Link>}
      </div>
    </section>
  );
}
