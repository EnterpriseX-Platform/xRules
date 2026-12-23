'use client';
// Products side by side: per step, each rule is the same in every product, changed in some, or a product's own.
// How a product takes a shared rule is changed here (the same rules, copy and change, own rules). The settings that differ follow;
// they are changed on Settings.
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { unseen } from '@/lib/rule-lines';
import { PageHead, Table, TableBox, Td } from '@/components/pipeline/ui';
import { Empty } from '@/components/ui/frame';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { useCan } from '@/lib/perms';
import { MODES, NewProductFrom, type Mode } from '@/components/topic/Library';

const sig = (d: any) => JSON.stringify(d?.definition || {});

export default function ComparePage() {
  const { projectId } = useParams<{ projectId: string }>();
  const router = useRouter(); const qc = useQueryClient();
  const can = useCan({ projectId });
  const { data: topics = [], isFetched } = useQuery({ queryKey: ['topics', projectId], queryFn: () => api.get<any[]>(`/platform/topics?project_id=${projectId}`) });
  const withProduct = (topics as any[]).filter(t => t.product);
  const [picked, setPicked] = useState<string[] | null>(null);
  const ids = picked ?? withProduct.slice(0, 3).map(t => t.id);
  const full = useQueries({ queries: ids.map(id => ({ queryKey: ['topic', id], queryFn: () => api.get<any>(`/platform/topics/${id}`) })) });
  const cols = full.map(q => q.data).filter(Boolean) as any[];
  const [cloneFrom, setCloneFrom] = useState<any>(null);
  const [onlyDiff, setOnlyDiff] = useState(true);
  const setMode = useMutation({ meta: { failLabel: "Couldn't change" }, mutationFn: ({ id, mode }: { id: string; mode: Mode }) => api.post(`/platform/library/ref/${id}`, { mode }), onSuccess: () => ids.forEach(id => qc.invalidateQueries({ queryKey: ['topic', id] })) });

  // rows: step → rule name, a cell per product
  const groups = useMemo(() => {
    const order: string[] = []; const m = new Map<string, Map<string, Record<string, any>>>();
    for (const t of cols) {
      const ds: any[] = (t.decisions || []).filter((d: any) => String(d.status).toLowerCase() !== 'archived'); const stages: any[] = t.shape === 'steps' ? t.stages || [] : [];
      for (const d of ds) {
        const step = stages.find(s => s.items.includes(d.id))?.name || 'Not in a step';
        if (!m.has(step)) { m.set(step, new Map()); order.push(step); }
        const key = d.libraryRef?.itemId ? `lib:${d.libraryRef.itemId}` : d.name.trim().toLowerCase();
        const row = m.get(step)!.get(key) || {}; row[t.id] = d; m.get(step)!.set(key, row);
      }
    }
    return order.map(step => ({ step, rows: Array.from(m.get(step)!.entries()).map(([key, cells]) => {
      const here = cols.filter(t => cells[t.id]); const sigs = new Set(here.map(t => sig(cells[t.id])));
      const state = here.length < cols.length ? 'own' : here.some(t => unseen(cells[t.id])) ? 'hidden' : sigs.size === 1 ? 'same' : 'changed';
      return { key, cells, state, name: (Object.values(cells)[0] as any).name };
    }) }));
  }, [cols]);
  const counts = groups.flatMap(g => g.rows).reduce((a, r) => ({ ...a, [r.state]: (a as any)[r.state] + 1 }), { same: 0, changed: 0, own: 0, hidden: 0 } as Record<string, number>);
  const several = cols.length > 1; const differing = onlyDiff && several;
  const shown = groups.map(g => ({ ...g, rows: g.rows.filter(r => !differing || r.state !== 'same') })).filter(g => g.rows.length);
  const reading = full.some(q => q.isLoading);
  const { data: settings } = useQuery({ queryKey: ['product-settings', projectId], queryFn: () => api.get<any>(`/platform/settings-table?project_id=${projectId}`) });
  const names = (Array.from(new Set(cols.map(t => t.product))) as string[]).filter(p => ((settings?.products || []) as string[]).includes(p));
  const valueOf = (r: any, p: string) => String(r.values?.[p] ?? '').trim();
  const settingRows = ((settings?.rows || []) as any[]).filter(r => new Set(names.map(p => valueOf(r, p))).size > 1);
  const toggle = (id: string) => setPicked(p => { const cur = p ?? ids; return cur.includes(id) ? cur.filter(x => x !== id) : [...cur, id]; });
  const STATE: Record<string, string> = { same: 'Same', changed: 'Changed', own: 'Own', hidden: 'You cannot view it' };

  return (
    <div className="page-pad">
      <PageHead title="Compare products" sub={several ? [`${counts.changed} changed`, `${counts.own} own`, counts.hidden > 0 && `${counts.hidden} you cannot view`, `${counts.same} same`].filter(Boolean).join(' · ') : undefined} />
      {isFetched && !withProduct.length && <Empty boxed action={<Link href={(topics as any[]).length ? `/p/${projectId}/topics/${(topics as any[])[0].id}?step=steps` : `/p/${projectId}/topics${can('products') ? '?new=1' : ''}`} className="h-9 rounded px-3.5 inline-flex items-center text-[13px] whitespace-nowrap border border-[#c6c6c6] bg-white text-[#0f62fe] hover:bg-[#f4f4f4] hover:no-underline">{(topics as any[]).length ? `Open ${(topics as any[])[0].name}` : can('products') ? 'New product' : 'Open products'}</Link>}>
        {(topics as any[]).length ? 'The Product field is empty on every product. Fill it in on the Steps step to compare them.' : 'No products to compare yet'}</Empty>}
      {withProduct.length > 0 && <div className="flex flex-wrap items-center gap-x-4 gap-y-2 mb-4 text-[14px]">
        <span className="text-[#525252]">Products</span>
        {withProduct.map(t => <label key={t.id} className="inline-flex items-center gap-2 cursor-pointer"><input type="checkbox" className="h-4 w-4 accent-[#161616]" checked={ids.includes(t.id)} onChange={() => toggle(t.id)} />{t.product} <span className="text-[#6f6f6f]">· {t.name}</span></label>)}
        <label className="ml-auto inline-flex items-center gap-2 cursor-pointer"><input type="checkbox" className="h-4 w-4 accent-[#161616]" checked={onlyDiff} onChange={e => setOnlyDiff(e.target.checked)} />Only differences</label>
      </div>}
      {withProduct.length > 0 && !ids.length && <Empty boxed>Choose the products to compare</Empty>}
      {reading && !cols.length && <div className="space-y-px" aria-busy="true">{[0, 1, 2, 3, 4].map(i => <div key={i} className="h-11 bg-[#f4f4f4]" />)}</div>}
      {cols.length > 0 && !reading && !shown.length && <Empty boxed>{differing && groups.length ? 'These products have the same rules' : 'No rules yet'}</Empty>}
      {cols.length > 0 && shown.length > 0 && (
        <div className="list-box"><TableBox label="Rules of the products">
          <table className="w-full text-[14px] border-collapse">
            <thead><tr className=""><th className="text-left font-semibold px-4 h-10 min-w-[200px]">Rule</th><th className="text-left font-semibold px-4 h-10 w-[100px]">Compared</th>
              {cols.map(t => <th key={t.id} className="text-left font-semibold px-4 h-10 min-w-[180px]"><span className="block">{t.product}</span>
                <span className="block font-normal text-[12px]"><Link href={`/p/${projectId}/topics/${t.id}?step=rules`}>Open</Link>{can('products') && <> · <button type="button" className="text-[#0f62fe] hover:underline" onClick={() => setCloneFrom(t)}>New product from this</button></>}</span></th>)}</tr></thead>
            <tbody>{shown.map(g => [
              <tr key={g.step}><td colSpan={2 + cols.length} className="px-4 pt-4 pb-1 text-[13px] font-semibold text-[#525252] border-b border-[#e0e0e0]">{g.step}</td></tr>,
              ...g.rows.map(r => (
                <tr key={g.step + r.key} className="border-b border-[#e0e0e0] align-top">
                  <td className="px-4 py-2">{r.name}</td>
                  <td className={`px-4 py-2 ${r.state === 'changed' ? 'text-[#8a3800]' : 'text-[#525252]'}`}>{several ? STATE[r.state] : '—'}</td>
                  {cols.map(t => { const d = r.cells[t.id]; if (!d) return <td key={t.id} className="px-4 py-2 text-[#6f6f6f]">—</td>;
                    const mode: Mode | undefined = d.libraryRef?.itemId ? d.libraryRef.mode || 'use' : undefined;
                    return <td key={t.id} className="px-4 py-2">
                      {unseen(d) ? <span className="block">{d.status === 'published' ? `Approved v${d.version}` : 'Draft'}</span> : <Link href={`/p/${projectId}/rules/${d.id}`} className="block">{d.status === 'published' ? `Approved v${d.version}` : 'Draft'}</Link>}
                      {mode ? can('products', 'edit', { product: t.product, topicId: t.id, ruleId: d.id })
                          ? <span className="block mt-1 max-w-[190px]" role="group" aria-label={`How ${t.product} takes ${d.name}`}><Dropdown value={mode} disabled={setMode.isPending} options={MODES.map(m => ({ value: m.v, label: m.label }))} onChange={v => mode !== v && setMode.mutate({ id: d.id, mode: v as Mode })} /></span>
                          : <span className="block text-[13px] text-[#525252]">{MODES.find(m => m.v === mode)?.label}</span>
                        : d.library ? <span className="block text-[13px] text-[#525252]">Shared rule</span> : null}
                    </td>; })}
                </tr>)),
            ])}</tbody>
          </table>
        </TableBox></div>
      )}
      {names.length > 1 && <section className="mt-8">
        <div className="flex items-baseline gap-4 mb-2"><h2 className="flex-1 text-[16px] text-[#161616]">Settings that differ</h2><Link href={`/p/${projectId}/product-settings`} className="text-[14px] text-[#0f62fe] hover:underline">Open Settings</Link></div>
        <Table head={['Setting', ...names]} empty={settingRows.length ? undefined : <Empty>{(settings?.rows || []).length ? 'These products have the same settings' : 'No settings yet'}</Empty>}>
          {settingRows.map(r => <tr key={r.id}><Td className="!whitespace-normal break-words">{r.name}</Td>{names.map(p => <Td key={p}>{valueOf(r, p) || '—'}</Td>)}</tr>)}
        </Table>
      </section>}
      {cloneFrom && <NewProductFrom topic={cloneFrom} onClose={() => setCloneFrom(null)} onMade={id => { setCloneFrom(null); qc.invalidateQueries({ queryKey: ['topics', projectId] }); router.push(`/p/${projectId}/topics/${id}`); }} />}
    </div>
  );
}
