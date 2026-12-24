'use client';
import { GroupedList, useListParams, distinctFrom } from '@/components/ui/GroupedList';
import { Status } from '@/components/ui/frame';
// Products: the business user's home in a project. A project without one shows how to start.
import { useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { useEffect } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { PageHead, Btn, Input, Modal, fmtTime } from '@/components/pipeline/ui';
import { useCan } from '@/lib/perms';
import { listStage } from '@/lib/product-stage';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { NewProductFrom } from '@/components/topic/Library';
import { useReasons } from '@/components/vocab/ReasonCodes';
import { CaseImport } from '@/components/test/CaseImport';
import { ValueCombo } from '@/components/rule/ValueCombo';
import { FreezeLine } from '@/components/ProjectFreeze';

export default function TopicsPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const router = useRouter();
  const qc = useQueryClient();
  const can = useCan({ projectId }); const mayMake = can('products'), mayData = can('data');
  const [open, setOpen] = useState(false);
  const sp = useSearchParams();
  useEffect(() => { if (sp?.get('new') === '1' && mayMake) { setOpen(true); router.replace(`/p/${projectId}/topics`); } }, [sp, mayMake]); // eslint-disable-line react-hooks/exhaustive-deps
  const [f, setF] = useState<any>({ name: '', goal: '', from: 'blank', description: '', product: '', source: '' });
  const [source, setSource] = useState<any>(null);   // the product a new one is made from
  const { data: tpls = [] } = useQuery({ queryKey: ['topic-templates'], queryFn: () => api.get<any[]>('/platform/topics/templates'), enabled: open });
  const productsCols = [{ header: 'Product', serverKey: 'name' }, { header: 'Stage', serverKey: 'live' }, { header: 'Changed', serverKey: 'updatedAt', type: 'date' }];
  const productsParams = useListParams('products', productsCols);
  const { data: productsPage } = useQuery({ queryKey: ['products-page', projectId, productsParams], queryFn: () => api.get<any>(`/platform/topics?project_id=${projectId}&${productsParams}`), placeholderData: (p: any) => p, meta: { page: true } });
  const { data: topics = [], isSuccess: isFetched } = useQuery({ queryKey: ['topics', projectId], queryFn: () => api.get<any[]>(`/platform/topics?project_id=${projectId}`), meta: { page: true } });
  // where each product is and its next step, as its own page says it
  const { data: ways = [] } = useQuery({ queryKey: ['journey', 'all', projectId], queryFn: () => api.get<any[]>(`/platform/journeys?project_id=${projectId}`), retry: false });
  const wayOf = (id: string) => (ways as any[]).find(w => w.topicId === id);
  const start = (from = 'blank') => { create.reset(); setF({ name: '', goal: '', from, description: '', product: '', source: '' }); setOpen(true); };
  const create = useMutation({ meta: { silent: true }, mutationFn: () => f.from === 'existing' ? api.get<any>(`/platform/topics/${f.source}`) : f.from === 'blank' || f.from === 'steps' ? api.post<any>('/platform/topics', { projectId, name: f.name, goal: f.goal, product: f.product || undefined, shape: f.from === 'steps' ? 'steps' : 'questions' })
      : api.post<any>('/platform/topics/start', { projectId, name: f.name, ...(f.from === 'describe' ? { description: f.description } : { template: f.from }) }),
    onSuccess: (t: any) => { setOpen(false); if (f.from === 'existing') { setSource(t); return; } qc.invalidateQueries({ queryKey: ['topics', projectId] }); router.push(`/p/${projectId}/topics/${t.id}`); } });

  // the start guide: what a new project needs, in order, each with the button that does it (a product: the one in the head)
  const { data: words = [] } = useQuery({ queryKey: ['vocab', projectId], queryFn: () => api.get<any[]>(`/platform/vocabulary?project_id=${projectId}`) });
  const { data: reasons = [] } = useReasons(projectId);
  const { data: cases = [] } = useQuery({ queryKey: ['project-cases', projectId], queryFn: () => api.get<any[]>(`/platform/tests?project_id=${projectId}`) });
  const [casesOpen, setCasesOpen] = useState(false);
  useEffect(() => { if (open) { const h = setTimeout(() => document.getElementById('tp-name')?.focus(), 60); return () => clearTimeout(h); } }, [open]);
  const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
  const steps = [
    { name: 'Bring in the data the rules will read', done: (words as any[]).length ? count((words as any[]).length, 'field') : '', act: 'Import a sample', may: mayData, go: () => router.push(`/p/${projectId}/vocabulary?import=1`) },
    { name: 'Bring in the reasons an answer can give', done: (reasons as any[]).length ? count((reasons as any[]).length, 'reason') : '', act: 'Import reasons', may: mayData, go: () => router.push(`/p/${projectId}/vocabulary/reasons?import=1`) },
    { name: 'Make the first product', done: '', act: '', may: false, go: () => start('steps') },
    { name: 'Bring in test cases with their expected results', done: (cases as any[]).length ? count((cases as any[]).length, 'test case') : '', act: 'Import test cases', may: mayMake, go: () => setCasesOpen(true) },
  ];
  const products = Array.from(new Set((topics as any[]).map(t => t.product).filter(Boolean))) as string[];
  const empty = isFetched && !(topics as any[]).length;

  return (
    <div className="page-pad">
      <PageHead title="Products" sub={isFetched ? `${topics.length} product${topics.length === 1 ? '' : 's'}` : undefined}
        primary={mayMake && <Btn onClick={() => start(empty ? 'steps' : 'blank')}>New product</Btn>} />
      <FreezeLine projectId={projectId} />
      {casesOpen && <CaseImport projectId={projectId} topicId={(topics as any[]).length === 1 ? (topics as any[])[0].id : undefined} onClose={() => setCasesOpen(false)} />}
      {source && <NewProductFrom topic={source} onClose={() => setSource(null)} onMade={id => { setSource(null); qc.invalidateQueries({ queryKey: ['topics', projectId] }); router.push(`/p/${projectId}/topics/${id}`); }} />}
      {empty ? (
        <section>
          <div className="flex items-baseline justify-between gap-4 mb-2"><h2 className="text-[16px] text-[#161616]">No products yet. To start:</h2><Link href="/help" className="text-[14px] text-[#0f62fe] hover:underline">User guide</Link></div>
          <ol className="m-0 p-0 list-none list-box">{steps.map((x, i) => (
            <li key={x.name} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 min-h-14 py-2 border-b border-[#e0e0e0] last:border-b-0 text-[14px]">
              <span className="w-6 text-[#525252] tabular-nums">{i + 1}</span><span className="flex-1 min-w-[220px] text-[#161616]">{x.name}</span>
              {x.done && <span className="text-[#525252]">{x.done}</span>}
              {x.may && <Btn kind="tertiary" onClick={x.go}>{x.act}</Btn>}
            </li>))}</ol>
        </section>
      ) : <GroupedList listKey="products" tagKind="product" isLoading={!productsPage} server={{ total: productsPage?.total ?? 0, distinct: distinctFrom(`/platform/topics?project_id=${projectId}&${productsParams}`) }}
        rows={((productsPage?.items || []) as any[]).map(t => ({ ...t, product: t.product || null, status: listStage(t, wayOf(t.id)).words }))}
        emptyText="No products yet"
        hrefFor={(t) => `/p/${projectId}/topics/${t.id}`}
        columns={[
          { header: 'Product', minWidth: 280, serverKey: 'name', value: (t: any) => t.name, cell: (t: any) => <div className="whitespace-normal break-words py-2"><div className="text-[15px] text-[#161616]">{t.name}</div>{t.goal && <div title={t.goal} className="text-[13px] text-[#525252] line-clamp-2">{t.goal}</div>}</div> },
          { header: 'Stage', width: '180px', cell: (t: any) => { const st = listStage(t, wayOf(t.id)); const [word, note] = st.words.split(', '); return <><Status tone={st.tone}>{word}</Status>{note && <div className="text-[13px] text-[#525252]">{note[0].toUpperCase() + note.slice(1)}</div>}</>; } },
          // what the product needs next, and the tab where it is done
          { header: 'Next step', width: '180px', cell: (t: any) => { const n = wayOf(t.id)?.next; return n ? <Link href={`/p/${projectId}/topics/${t.id}?step=${n.step}`} onClick={e => e.stopPropagation()} className="text-[14px] text-[#0f62fe] hover:underline">{n.label}</Link> : <span className="text-[14px] text-[#525252]">{wayOf(t.id) ? 'Nothing' : '—'}</span>; } },
          { header: 'Tests', width: '150px', cell: (t: any) => { const { total, pass, run } = t.tests; return <span className="text-[13px] text-[#525252] whitespace-nowrap tabular-nums">{!total ? 'No cases' : !run ? `${total} not run` : pass < total ? `${pass} of ${total} pass` : `All ${total} pass`}</span>; } },
          { header: 'Rules', width: '130px', cell: (t: any) => <span className="text-[13px] text-[#525252] tabular-nums whitespace-nowrap">{t.shape === 'steps' ? `${count(t.stages, 'step')} · ` : ''}{count(t.decisions, 'rule')}</span> },
          { header: 'Changed', width: '160px', serverKey: 'updatedAt', type: 'date', value: (t: any) => t.updatedAt, cell: (t: any) => <span className="text-[12px] text-[#6f6f6f] whitespace-nowrap">{fmtTime(t.updatedAt)}</span> },
        ]}
      />}
      {open && (
        <Modal title="New product" onClose={() => setOpen(false)} onSubmit={() => create.mutate()} submitLabel={f.from === 'existing' ? 'Choose its rules' : create.isPending ? 'Creating' : 'Create product'}
          submitDisabled={create.isPending || ((f.from === 'blank' || f.from === 'steps') && !f.name.trim()) || (f.from === 'describe' && !f.description.trim()) || (f.from === 'existing' && !f.source)} error={create.error ? String((create.error as any).message) : null}>
          <div role="radiogroup" aria-label="Start from" className="tiles sm:grid-cols-2">
            {[{ key: 'blank', name: 'Empty', goal: 'Who qualifies · How much · Which one' }, { key: 'steps', name: 'In steps', goal: 'Policy → Income → Affordability → Score → Line → Verification → Final' }, { key: 'describe', name: 'Describe it', goal: 'Type what it decides' }, ...((topics as any[]).length ? [{ key: 'existing', name: 'From an existing product', goal: 'Use the same rules, copy and change, or own rules' }] : []), ...(tpls as any[]).map(t => ({ key: t.key, name: t.name, goal: `${t.decisions} rule${t.decisions === 1 ? "" : "s"} · ${t.terms} data` }))].map(o => (
              <button key={o.key} type="button" role="radio" aria-checked={f.from === o.key} onClick={() => setF({ ...f, from: o.key })}
                className={`text-left p-4 ${f.from === o.key ? 'bg-[#edf5ff] outline outline-2 outline-[#0f62fe] -outline-offset-2' : 'bg-white hover:bg-[#f4f4f4]'}`}>
                <div className="text-[14px] text-[#161616]">{o.name}</div><div className="text-[12px] text-[#525252] mt-0.5">{o.goal}</div>
              </button>
            ))}
          </div>
          {f.from === 'existing' ? <div><div className="text-[12px] text-[#525252] mb-1.5">Made from</div><Dropdown value={f.source} placeholder="Choose a product" onChange={v => setF({ ...f, source: v })} options={(topics as any[]).map(t => ({ value: t.id, label: t.product && t.product !== t.name ? `${t.product} · ${t.name}` : t.name }))} /></div> : <>
          <div><div className="text-[12px] text-[#525252] mb-1.5">Product</div><ValueCombo block className="w-full h-10 px-4 bg-[#f4f4f4] border-b border-[#8d8d8d] text-[14px] outline-none focus:outline focus:outline-2 focus:outline-[#0f62fe] focus:-outline-offset-2" value={f.product} values={products} placeholder="New Acquisition" ariaLabel="Product" onChange={v => setF({ ...f, product: v })} /></div>
          <Input id="tp-name" label={f.from === 'blank' || f.from === 'steps' ? 'Name' : 'Name (optional)'} value={f.name} onChange={(v: string) => setF({ ...f, name: v })} placeholder="Budget screening 2027" />
          {(f.from === 'blank' || f.from === 'steps') && <Input id="tp-goal" label="Goal" value={f.goal} onChange={(v: string) => setF({ ...f, goal: v })} placeholder="Fund the projects that matter most within the ceiling" />}
          {f.from === 'describe' && <div><label htmlFor="tp-desc" className="block text-[12px] text-[#525252] mb-1.5">What does it decide?</label>
            <textarea id="tp-desc" className="w-full h-24 px-3 py-2 bg-[#f4f4f4] border-b border-[#8d8d8d] text-[14px] outline-none focus:outline focus:outline-2 focus:outline-[#0f62fe] focus:-outline-offset-2" value={f.description} onChange={e => setF({ ...f, description: e.target.value })} placeholder="Rank budget requests by impact and urgency and fund them until the ceiling is reached" /></div>}</>}
        </Modal>
      )}
    </div>
  );
}
