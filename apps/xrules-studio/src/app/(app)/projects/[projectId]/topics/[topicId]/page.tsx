'use client';
import { toastChanged } from '@/lib/listRemove';
import { appLocale } from '@/lib/locale';
import { OverflowMenu, Status, PassCount } from '@/components/ui/frame';
import { EnvLine } from '@/components/DraftLine';
// One product, set up in order: a step bar (Data → Reasons & outcomes → Steps → Rules → Test → Approval → Go live), one screen per step.
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, rulesApi, flowsApi } from '@/lib/api';
import { Btn, Input, Modal } from '@/components/pipeline/ui';
import { useCan } from '@/lib/perms';
import { TestPanel } from '@/components/test/TestPanel';
import { TopicMap, type AddKind } from '@/components/topic/TopicMap';
import { GoLiveStep } from '@/components/topic/GoLive';
import { TopicRipple } from '@/components/topic/TopicRipple';
import { TopicTestsLine } from '@/components/topic/TopicTests';
import { JOURNEY, type JourneyStep, StepBar, NextBar, DataStep, ReasonsStep, StepsStep, caseSummary, journeyDone, topicWords, useJourney, useTopicLinks } from '@/components/topic/TopicJourney';
import { useReasons } from '@/components/vocab/ReasonCodes';
import { EditableName } from '@/components/ui/EditableName';
import { ValueCombo } from '@/components/rule/ValueCombo';
import { useTerms } from '@/lib/terms';
import { useDevMode } from '@/lib/devmode';
import { NewProductFrom } from '@/components/topic/Library';

// Old tab URLs (/qualify, /tests, /steps, …) land on the map; /approval opens that view; /simulate (now part of Test) opens Test.
const OLD_VIEW: Record<string, string> = { approval: 'approval' };
function strategyGraph() {
  const steps: [string, string, any][] = [['in', 'input', { label: 'Request' }], ['items', 'items', { label: 'Requests', from: 'input.items' }], ['filter', 'screen', { label: 'Who qualifies' }],
    ['score', 'score', { label: 'Score', expression: '' }], ['rank', 'rank', { label: 'Rank', weights: [{ term: 'score', weight: 1 }] }], ['pick', 'pick', { label: 'Allocate', mode: 'budget', budget: 'budget', cost: '' }], ['out', 'output', { label: 'Result' }]];
  return { nodes: steps.map(([id, type, data], i) => ({ id, type, position: { x: 60 + (i % 4) * 300, y: 80 + Math.floor(i / 4) * 180 }, data: { kind: type, ...data } })),
    edges: steps.slice(1).map(([id], i) => ({ id: `e${i}`, source: steps[i][0], target: id })) };
}
export default function TopicPage() {
  const { projectId, topicId } = useParams<{ projectId: string; topicId: string }>();
  const pathname = usePathname() || ''; const router = useRouter(); const sp = useSearchParams();
  const base = `/p/${projectId}/topics/${topicId}`;
  const seg = pathname.split('/')[5];
  const toTest = seg === 'simulate' || seg === 'tests' || sp?.get('view') === 'simulate';
  useEffect(() => { if (toTest) router.replace(`${base}?step=cases`, { scroll: false }); else if (seg) router.replace(OLD_VIEW[seg] ? `${base}?view=${OLD_VIEW[seg]}` : base, { scroll: false }); }, [seg, base, router, toTest]);
  const view = (OLD_VIEW[seg || ''] || sp?.get('view') || 'map') as 'map' | 'approval';
  const qc = useQueryClient(); const canDo = useCan({ projectId });
  const { data: t } = useQuery({ queryKey: ['topic', topicId], queryFn: () => api.get<any>(`/platform/topics/${topicId}`) });
  useEffect(() => { try { localStorage.setItem(`xr-last-topic:${projectId}`, topicId); } catch {} }, [projectId, topicId]);
  const [creating, setCreating] = useState<AddKind | null>(null);
  const { data: allTopics = [] } = useQuery({ queryKey: ['topics', projectId], queryFn: () => api.get<any[]>(`/platform/topics?project_id=${projectId}`) });
  const setProduct = useMutation({ mutationFn: (product: string) => api.post(`/platform/topics/${topicId}/update`, { product }), onSuccess: () => { qc.invalidateQueries({ queryKey: ['topic', topicId] }); qc.invalidateQueries({ queryKey: ['topics', projectId] }); } });
  const setSettings = useMutation({ meta: { failLabel: "Couldn't save" }, mutationFn: (settings: any) => api.post(`/platform/topics/${topicId}/update`, { settings }), onSuccess: () => { qc.invalidateQueries({ queryKey: ['topic', topicId] }); } });
  const [name, setName] = useState('');
  const [cloning, setCloning] = useState(false);
  const { data: links } = useTopicLinks(t);
  const { data: reasons = [] } = useReasons(projectId);
  const { data: cases = [] } = useQuery({ queryKey: ['topic-tests', topicId], queryFn: () => api.get<any[]>(`/platform/tests/target/topic/${topicId}`) });
  // the name box takes the typing straight away
  useEffect(() => { if (creating) { const h = setTimeout(() => document.getElementById('tp-new')?.focus(), 60); return () => clearTimeout(h); } }, [creating]);
  const create = useMutation({ meta: { silent: true },
    mutationFn: async (k: AddKind) => {
      if (k.type === 'STRATEGY') return { kind: 'flow', r: await flowsApi.create({ name, projectId, kind: 'DECISION', topicId, graph: strategyGraph() }) };
      const r = await rulesApi.create({ project_id: projectId, name, type: k.type, topic_id: topicId, ...(k.type === 'FORMULA' && { definition: { lines: [] } }) });
      if (k.stageId) await api.post(`/platform/topics/${topicId}/stages`, { stages: (t.stages || []).map((s: any) => (s.id === k.stageId ? { ...s, items: [...s.items, r.id] } : s)) });
      return { kind: 'rule', r };
    },
    onSuccess: ({ kind, r }: any) => { qc.invalidateQueries({ queryKey: ['topic', topicId] }); setCreating(null); router.push(kind === 'flow' ? `/p/${projectId}/flows/${r.id}` : `/p/${projectId}/rules/${r.id}`); } });
  const items: any[] = t?.decisions || [];
  const journey = useJourney(topicId, [t?.updatedAt, ...items.map(d => `${d.id}${d.updatedAt}${d.status}${d.reviewState}`), ...(cases as any[]).map(c => `${c.id}${c.lastStatus}`)].join());
  if (!t) return null;
  const ds: any[] = items;
  const may = canDo('products', 'edit', { product: t.product, topicId });
  const NEW_LABEL = { DECISION_TABLE: 'New rule · check and give reasons', FORMULA: 'New rule · work out a value', STRATEGY: 'New rule · choose' };
  // ?step= accepts the step's id or the word on its tab (outcomes, test, tests, cases…)
  const STEP_ALIAS: Record<string, string> = { outcomes: 'reasons', 'outcomes-reasons': 'reasons', reasons: 'reasons', test: 'cases', tests: 'cases', cases: 'cases', data: 'data', steps: 'steps', rules: 'rules', approval: 'approval', approvals: 'approval', golive: 'golive', 'go-live': 'golive', live: 'golive', release: 'golive' };
  const asked = STEP_ALIAS[String(sp?.get('step') || '').toLowerCase()] || sp?.get('step') || '';
  const step: JourneyStep = (JOURNEY.some(j => j.id === asked) ? asked : view === 'approval' ? 'approval' : ds.length ? 'rules' : 'data') as JourneyStep;
  const pick = (s: JourneyStep) => router.replace(`${base}?step=${s}`, { scroll: false });
  const products = Array.from(new Set(((allTopics as any[]) || []).map((x: any) => x.product).filter(Boolean))) as string[];
  const form = (parts: Part[]) => <TopicSettingsForm parts={parts} projectId={projectId} topic={t} canWrite={may} products={products}
    onProduct={v => setProduct.mutate(v)} onSave={v => setSettings.mutate(v)} error={setSettings.error ? String((setSettings.error as any).message) : null} />;
  const cs = caseSummary(cases as any[]);
  // the journey says what is done; until it arrives, what the page already knows
  const done = journey ? (Object.fromEntries(JOURNEY.map(s => [s.id, journey.steps[s.id].done])) as Record<JourneyStep, boolean>) : journeyDone(t, (topicWords(t, links)).length, (reasons as any[]).length, cs.total);
  const outputs = ds.flatMap((d: any) => [...(d.definition?.outputs || []), ...(d.type === 'FORMULA' ? d.definition?.lines || [] : [])]).map((o: any) => o?.name).filter(Boolean).map((n: string) => ({ path: n, name: n }));

  return (
    <div className="page-pad">
      <div className="page-head !pb-2">
      {(() => {
        const st = journey?.state;
        // where it is on its way to live, from the same answer as the steps; publishing alone is not live
        const tone = !st ? 'draft' : st.key === 'live' ? 'pass' : st.key === 'draft' ? 'draft' : 'attn';
        return (<>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <h1 className="text-[24px] leading-8 text-[#161616] min-w-0"><EditableName name={t.name} canEdit={may} label="Product name" className="text-[24px] leading-8" onSave={async n => { await api.post(`/platform/topics/${topicId}/update`, { name: n }); qc.invalidateQueries({ queryKey: ['topic', topicId] }); }} /></h1>
            {st && <Status tone={tone}>{st.label}</Status>}
            {st?.liveIn && <span className="text-[13px] text-[#525252]">An earlier version is live in {st.liveIn}</span>}
            {st?.waitingOn && <span className="text-[13px] text-[#525252]">Waiting on <b className="font-semibold text-[#161616]">{st.waitingOn}</b></span>}
            <div className="ml-auto flex items-center gap-2">
              <OverflowMenu items={[
                { label: 'Champion and challenger', href: `/p/${projectId}/topics/${topicId}/challengers` },
                { label: 'What if', href: `/p/${projectId}/topics/${topicId}/impact` },
                { label: 'Simulation', href: `/p/${projectId}/topics/${topicId}/simulation` },
                { label: 'Ready to go live?', href: `/p/${projectId}/go-live?product=${encodeURIComponent(t.product || '')}`, hidden: !t.product },
                { label: 'New product from this', hidden: !canDo('products'), onClick: () => setCloning(true) },
                { label: 'Retire product', danger: true, hidden: !may, onClick: async () => {
                  await api.post(`/platform/topics/${topicId}/remove`, {}); qc.invalidateQueries({ queryKey: ['topics', projectId] });
                  // Undo brings it back from Deleted items (its rules and flows re-attached)
                  toastChanged(`Retired ${t.name}`, { href: '/settings/deleted', label: 'Deleted items' }, async () => { const del = await api.get<any[]>('/tenant/deleted').catch(() => [] as any[]); const hit = del.find((d: any) => d.kind === 'topic' && d.name === t.name); if (hit) await api.post('/tenant/deleted/restore', { ref: hit.ref }); qc.invalidateQueries({ queryKey: ['topics', projectId] }); });
                  router.push(`/p/${projectId}/topics`);
                } },
              ]} />
            </div>
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 text-[13px] text-[#525252]">
            <span>{settingsSummary(t)}</span><span className="text-[#c6c6c6]">·</span><EnvLine projectId={projectId} /><span className="text-[#c6c6c6]">·</span>
            {cs.total ? <PassCount pass={cs.pass} total={cs.total} ran={!!cs.run} suffix="cases pass" /> : <span>No cases</span>}
          </div>
        </>);
      })()}
      <div className="mt-3"><StepBar current={step} done={done} onPick={pick} /></div>
      </div>

      {step === 'data' && <DataStep projectId={projectId} topic={t} canWrite={may} />}
      {step === 'reasons' && <ReasonsStep projectId={projectId} topic={t} canWrite={may} settings={form(['noReason', 'outputs'])} />}
      {step === 'steps' && <StepsStep topic={t} canWrite={may} settings={form(['product', 'date'])} onOpenRules={() => pick('rules')} />}
      {step === 'rules' && <TopicMap projectId={projectId} topic={t} canWrite={may} onAdd={k => { setName(''); setCreating(k); }} onSimulate={() => pick('cases')} />}
      {step === 'cases' && <>
        <div className="flex flex-wrap items-center gap-x-2 mb-4 text-[14px]">
          <Link href={`${base}/simulation`} className="h-10 px-4 inline-flex items-center border border-[#0f62fe] text-[#0f62fe] hover:bg-[#0f62fe] hover:text-white hover:no-underline">Simulate on past requests</Link>
          <Link href={`${base}/impact`} className="h-10 px-4 inline-flex items-center text-[#0f62fe] hover:bg-[#e8e8e8] hover:no-underline">What if</Link>
        </div>
        <TestPanel projectId={projectId} topic={t} /></>}
      {step === 'approval' && <TopicRipple projectId={projectId} topic={t} journey={journey} onCases={() => pick('cases')} onGoLive={() => pick('golive')} />}
      {step === 'golive' && <GoLiveStep projectId={projectId} topic={t} journey={journey} onPick={pick} />}
      <NextBar step={step} onPick={pick} stage={journey?.steps[step]} />

      {cloning && <NewProductFrom topic={t} onClose={() => setCloning(false)} onMade={id => { setCloning(false); qc.invalidateQueries({ queryKey: ['topics', projectId] }); router.push(`/p/${projectId}/topics/${id}`); }} />}
      {creating && (
        <Modal title={NEW_LABEL[creating.type]} onClose={() => setCreating(null)} onSubmit={() => create.mutate(creating)} submitLabel={create.isPending ? 'Creating…' : 'Create'} submitDisabled={!name.trim() || create.isPending} error={create.error ? String((create.error as any).message) : null}>
          <Input id="tp-new" label="Name" value={name} onChange={setName} />
        </Modal>
      )}
    </div>
  );
}

type Part = 'product' | 'date' | 'noReason' | 'outputs';
const OUTS = ['Approve', 'Refer', 'Decline', 'Reject', 'Cancel', 'Pending'];
const fmtDate = (v: string) => { const m = String(v || '').match(/^(\d{4})-?(\d{2})-?(\d{2})$/); if (!m) return v; return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).toLocaleDateString(appLocale(), { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }); };
/** "New Acquisition · as of 26 Nov 2025" */
function settingsSummary(t: any) { const s = t.settings || {}; return [t.product || 'No product', s.decisionDate ? `decision date ${fmtDate(s.decisionDate)}` : 'decision date today'].join(' · '); }

/** What the topic is set to, shown in the step it belongs to (product and date with the steps, outcome with the reasons). */
function TopicSettingsForm({ parts, projectId, topic, canWrite, products, onProduct, onSave, error }: {
  parts: Part[]; projectId: string; topic: any; canWrite: boolean; products: string[]; onProduct: (v: string) => void; onSave: (v: any) => void; error: string | null;
}) {
  const settings = topic.settings || {};
  const { terms, label } = useTerms(projectId);
  const [d, setD] = useState<string | null>(null);
  const { data: catalogue = [] } = useReasons(projectId);
  const nr = settings.noReason || {}; const o = settings.outputs || {};
  const [dev] = useDevMode();
  const box = 'h-10 w-full bg-[#f4f4f4] border-b border-[#8d8d8d] px-3 text-[14px] text-[#161616] outline-none focus:outline focus:outline-2 focus:outline-[#0f62fe] focus:-outline-offset-2';
  const commit = () => { if (d === null) return; if (d.trim() !== (settings.decisionDate || '')) onSave({ decisionDate: d.trim() }); setD(null); };
  const words = terms.map(t => label(t.path));
  const pathOf = (v: string) => { const x = v.trim(); if (!x) return ''; return terms.find(t => label(t.path) === x || t.term === x || t.path === x)?.path || x; };
  const field = (id: string, title: string, children: React.ReactNode) => (
    <div className="space-y-1"><label htmlFor={id} className="block text-[12px] text-[#525252]">{title}</label>{children}</div>
  );
  const show = (v: any, empty: string) => <div className="h-10 flex items-center text-[14px] text-[#161616]">{v || empty}</div>;
  const out = (k: 'decision' | 'result' | 'reasons', title: string) => (
    field(`tp-out-${k}`, title, <>
      {canWrite ? <ValueCombo block id={`tp-out-${k}`} className={box} value={o[k] ? label(o[k]) : ''} placeholder="No word" ariaLabel={title} values={words} onChange={v => onSave({ outputs: { [k]: pathOf(v) } })} /> : show(o[k] && label(o[k]), 'No word')}
    </>)
  );
  return (
    <div className="bg-white border border-[#e0e0e0] px-4 py-4 space-y-6 text-[14px]">
          {parts.includes('product') && <section className="space-y-3">
            {field("tp-product", "Product", <>{canWrite ? <ValueCombo block id="tp-product" className={box} value={topic.product || ''} placeholder="None" ariaLabel="Product" values={products} onChange={onProduct} /> : show(topic.product, 'None')}</>)}
          </section>}
          {parts.includes('date') && <section className="space-y-3">
            {field("tp-asof", "Decision date (blank = today)", <>{canWrite
              ? <input id="tp-asof" className={`${box} tabular-nums`} placeholder="Today" value={d ?? (settings.decisionDate || '')} onChange={e => setD(e.target.value)} onBlur={commit} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); commit(); } if (e.key === 'Escape') { e.stopPropagation(); setD(null); } }} />
              : show(settings.decisionDate && fmtDate(settings.decisionDate), 'Today')}</>)}
          </section>}
          {parts.includes('noReason') && <section className="space-y-3">
            {field("tp-nr-outcome", "Outcome", <>{canWrite ? <ValueCombo block id="tp-nr-outcome" className={box} value={nr.outcome || ''} placeholder="Approve" ariaLabel="Outcome when no reason is given" values={(topic.outcomes || []).map((x: any) => x.name).concat(OUTS.filter(x => !(topic.outcomes || []).some((y: any) => y.name === x)))} onChange={v => onSave({ noReason: { outcome: v } })} /> : show(nr.outcome, 'Approve')}</>)}
            {field("tp-nr-code", "Final reason", <>{canWrite ? <ValueCombo block id="tp-nr-code" className={box} value={nr.code || ''} placeholder="None" ariaLabel="Reason given when no reason is raised" values={(catalogue as any[]).map((x: any) => x.code)} onChange={v => onSave({ noReason: { code: v } })} /> : show(nr.code && `${nr.code} · ${(catalogue as any[]).find((x: any) => x.code === nr.code)?.text || ''}`, 'None')}</>)}
          </section>}
          {parts.includes('outputs') && dev && <section className="space-y-3"><h3 className="text-[14px] font-semibold text-[#161616]">Field names in the answer</h3>
            {out('decision', 'Outcome')}{out('result', 'Outcome sent as')}{out('reasons', 'Reasons')}
          </section>}
          {error && <div className="text-[#da1e28]">{error}</div>}
    </div>
  );
}
