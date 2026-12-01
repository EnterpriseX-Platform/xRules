'use client';
import { GroupedList, useListParams, distinctFrom } from '@/components/ui/GroupedList';
import { Status, PassCount } from '@/components/ui/frame';
// Topics (เรื่อง): the business user's home in a project.
import { useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { useEffect } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { PageHead, Btn, Input, Modal, fmtTime } from '@/components/pipeline/ui';
import { usePerms } from '@/lib/perms';
import { useReasons } from '@/components/vocab/ReasonCodes';
import { CaseImport } from '@/components/test/CaseImport';
import { ValueCombo } from '@/components/rule/ValueCombo';

export default function TopicsPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const router = useRouter();
  const qc = useQueryClient();
  const perms = usePerms();
  const [open, setOpen] = useState(false);
  const sp = useSearchParams();
  useEffect(() => { if (sp?.get('new') === '1') { setOpen(true); router.replace(`/p/${projectId}/topics`); } }, [sp]); // eslint-disable-line react-hooks/exhaustive-deps
  const [f, setF] = useState<any>({ name: '', goal: '', from: 'blank', description: '', product: '' });
  const { data: tpls = [] } = useQuery({ queryKey: ['topic-templates'], queryFn: () => api.get<any[]>('/platform/topics/templates'), enabled: open });
  const productsCols = [{ header: 'Product', serverKey: 'name' }, { header: 'Stage', serverKey: 'live' }, { header: 'Changed', serverKey: 'updatedAt', type: 'date' }];
  const productsParams = useListParams('products', productsCols);
  const { data: productsPage } = useQuery({ queryKey: ['products-page', projectId, productsParams], queryFn: () => api.get<any>(`/platform/topics?project_id=${projectId}&${productsParams}`), placeholderData: (p: any) => p });
  const { data: topics = [], isFetched } = useQuery({ queryKey: ['topics', projectId], queryFn: () => api.get<any[]>(`/platform/topics?project_id=${projectId}`) });
  const create = useMutation({ meta: { silent: true }, mutationFn: () => f.from === 'blank' || f.from === 'steps' ? api.post<any>('/platform/topics', { projectId, name: f.name, goal: f.goal, product: f.product || undefined, shape: f.from === 'steps' ? 'steps' : 'questions' })
      : api.post<any>('/platform/topics/start', { projectId, name: f.name, ...(f.from === 'describe' ? { description: f.description } : { template: f.from }) }),
    onSuccess: (t: any) => { qc.invalidateQueries({ queryKey: ['topics', projectId] }); setOpen(false); router.push(`/p/${projectId}/topics/${t.id}`); } });

  // the start guide: what a new project needs, in order, each a way to do it, ticked when done
  const { data: words = [] } = useQuery({ queryKey: ['vocab', projectId], queryFn: () => api.get<any[]>(`/platform/vocabulary?project_id=${projectId}`) });
  const { data: reasons = [] } = useReasons(projectId);
  const { data: cases = [] } = useQuery({ queryKey: ['project-cases', projectId], queryFn: () => api.get<any[]>(`/platform/tests?project_id=${projectId}`) });
  const [casesOpen, setCasesOpen] = useState(false);
  useEffect(() => { if (open) { const h = setTimeout(() => document.getElementById('tp-name')?.focus(), 60); return () => clearTimeout(h); } }, [open]);
  const steps = [
    { done: (words as any[]).length > 0, name: 'Bring in sample data', go: () => router.push(`/p/${projectId}/vocabulary?import=1`), note: `${(words as any[]).length} words` },
    { done: (reasons as any[]).length > 0, name: 'Bring in reason codes', go: () => router.push(`/p/${projectId}/vocabulary/reasons?import=1`), note: `${(reasons as any[]).length} reason codes` },
    { done: (cases as any[]).length > 0, name: 'Bring in test cases with expected results', go: () => setCasesOpen(true), note: `${(cases as any[]).length} test cases` },
    { done: (topics as any[]).length > 0, name: 'Make the first product', go: () => { setF({ name: '', goal: '', from: 'steps', description: '', product: '' }); setOpen(true); }, note: `${(topics as any[]).length} products` },
  ];
  // products group topics (New Acquisition, CLIP, …); topics without one come last
  const products = Array.from(new Set((topics as any[]).map(t => t.product).filter(Boolean))) as string[];
  const groups = [...products.map(name => ({ name, list: (topics as any[]).filter(t => t.product === name) })), ...((topics as any[]).some(t => !t.product) ? [{ name: '', list: (topics as any[]).filter(t => !t.product) }] : [])];
  void steps; // the setup list moved off this page: data, reasons and cases are reached from the product

  return (
    <div className="page-pad">
      <PageHead title="Products" sub={isFetched ? `${topics.length} product${topics.length === 1 ? '' : 's'}` : undefined} />
      {casesOpen && <CaseImport projectId={projectId} topicId={(topics as any[]).length === 1 ? (topics as any[])[0].id : undefined} onClose={() => setCasesOpen(false)} />}
      <GroupedList primary={perms.write ? <Btn onClick={() => { setF({ name: '', goal: '', from: 'blank', description: '', product: '' }); setOpen(true); }}>New product</Btn> : undefined} listKey="products" tagKind="product" isLoading={!productsPage} server={{ total: productsPage?.total ?? 0, distinct: distinctFrom(`/platform/topics?project_id=${projectId}&${productsParams}`) }}
        rows={((productsPage?.items || []) as any[]).map(t => ({ ...t, product: t.product || null, status: t.inReview ? 'Waiting approval' : t.live ? 'Live' : t.tests?.run ? 'Testing' : 'Draft' }))}
        emptyText="No products yet"
        emptyCta={perms.write ? <Btn onClick={() => setOpen(true)}>New product</Btn> : undefined}
        hrefFor={(t) => `/p/${projectId}/topics/${t.id}`}
        columns={[
          { header: 'Product', serverKey: 'name', value: (t: any) => t.name, cell: (t: any) => <><div className="text-[15px] text-[#161616]">{t.name}</div>{t.goal && <div title={t.goal} className="text-[13px] text-[#525252] line-clamp-1">{t.goal}</div>}</> },
          { header: 'Rules', cell: (t: any) => <span className="text-[13px] text-[#525252] tabular-nums whitespace-nowrap">{t.shape === 'steps' ? `${t.stages} step${t.stages === 1 ? '' : 's'} · ` : ''}{t.decisions} rule{t.decisions === 1 ? '' : 's'}</span> },
          { header: 'Tests', cell: (t: any) => <span className="text-[13px] whitespace-nowrap"><PassCount pass={t.tests.pass} total={t.tests.total} ran={!!t.tests.run} suffix="cases pass" /></span> },
          { header: 'Stage', cell: (t: any) => { const st = t.inReview ? 'Waiting approval' : t.live ? 'Live' : t.tests.run ? 'Testing' : 'Draft'; return <Status tone={st === 'Live' ? 'pass' : st === 'Waiting approval' ? 'attn' : 'draft'}>{st}{st === 'Live' && t.live < t.decisions ? ` · ${t.decisions - t.live} not live yet` : ''}</Status>; } },
          { header: 'Changed', serverKey: 'updatedAt', type: 'date', value: (t: any) => t.updatedAt, cell: (t: any) => <span className="text-[12px] text-[#6f6f6f] whitespace-nowrap">{fmtTime(t.updatedAt)}</span> },
        ]}
      />
      {open && (
        <Modal title="New product" onClose={() => setOpen(false)} onSubmit={() => create.mutate()} submitLabel={create.isPending ? 'Creating…' : 'Create'}
          submitDisabled={create.isPending || ((f.from === 'blank' || f.from === 'steps') && !f.name.trim()) || (f.from === 'describe' && !f.description.trim())} error={create.error ? String((create.error as any).message) : null}>
          <div role="radiogroup" aria-label="Start from" className="grid gap-px bg-[#e0e0e0] border border-[#e0e0e0] sm:grid-cols-2">
            {[{ key: 'blank', name: 'Empty', goal: 'Who qualifies · How much · Which one' }, { key: 'steps', name: 'Steps', goal: 'Policy → Income → Affordability → Score → Line → Verification → Final' }, { key: 'describe', name: 'Describe it', goal: 'Type what it decides' }, ...(tpls as any[]).map(t => ({ key: t.key, name: t.name, goal: `${t.decisions} rule${t.decisions === 1 ? "" : "s"} · ${t.terms} data` }))].map(o => (
              <button key={o.key} type="button" role="radio" aria-checked={f.from === o.key} onClick={() => setF({ ...f, from: o.key })}
                className={`text-left p-4 ${f.from === o.key ? 'bg-[#edf5ff] outline outline-2 outline-[#0f62fe] -outline-offset-2' : 'bg-white hover:bg-[#f4f4f4]'}`}>
                <div className="text-[14px] text-[#161616]">{o.name}</div><div className="text-[12px] text-[#525252] mt-0.5">{o.goal}</div>
              </button>
            ))}
          </div>
          <div><div className="text-[12px] text-[#525252] mb-1.5">Product</div><ValueCombo block className="w-full h-10 px-4 bg-[#f4f4f4] border-b border-[#8d8d8d] text-[14px] outline-none focus:outline focus:outline-2 focus:outline-[#0f62fe] focus:-outline-offset-2" value={f.product} values={products} placeholder="New Acquisition" ariaLabel="Product" onChange={v => setF({ ...f, product: v })} /></div>
          <Input id="tp-name" label={f.from === 'blank' || f.from === 'steps' ? 'Name' : 'Name (optional)'} value={f.name} onChange={(v: string) => setF({ ...f, name: v })} placeholder="Budget screening 2027" />
          {(f.from === 'blank' || f.from === 'steps') && <Input id="tp-goal" label="Goal" value={f.goal} onChange={(v: string) => setF({ ...f, goal: v })} placeholder="Fund the projects that matter most within the ceiling" />}
          {f.from === 'describe' && <div><label htmlFor="tp-desc" className="block text-[12px] text-[#525252] mb-1.5">What does it decide?</label>
            <textarea id="tp-desc" className="w-full h-24 px-3 py-2 bg-[#f4f4f4] border-b border-[#8d8d8d] text-[14px] outline-none focus:outline focus:outline-2 focus:outline-[#0f62fe] focus:-outline-offset-2" value={f.description} onChange={e => setF({ ...f, description: e.target.value })} placeholder="Rank budget requests by impact and urgency and fund them until the ceiling is reached" /></div>}
        </Modal>
      )}
    </div>
  );
}
