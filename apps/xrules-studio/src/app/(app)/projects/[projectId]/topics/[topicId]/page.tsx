'use client';
import { toastChanged } from '@/lib/listRemove';
import { appLocale } from '@/lib/locale';
import { Status, PassCount } from '@/components/ui/frame';
import { EnvLine } from '@/components/DraftLine';
// One product. With rules: four tabs, Rules · Test · Approval · Go live, and what is set once under "Set up" in the menu.
// A new product is set up in order: a step bar (Data → Outcomes & reasons → Steps → Rules → …) with one screen per step and Next.
import { useEffect, useState } from 'react';
import { useParams, usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, rulesApi, flowsApi } from '@/lib/api';
import { Input, Modal, PageHead, fmtTime } from '@/components/pipeline/ui';
import { useCan } from '@/lib/perms';
import { TestPanel } from '@/components/test/TestPanel';
import { Segments } from '@/components/test/Segments';
import { SETUP_STEPS, patchQuery, stepOf, type ProductStep } from '@/lib/product-address';
import { TopicMap, type AddKind } from '@/components/topic/TopicMap';
import { GoLiveStep } from '@/components/topic/GoLive';
import { TopicRipple } from '@/components/topic/TopicRipple';
import { JOURNEY, type JourneyStep, StepBar, NextBar, StepMissing, DataStep, ReasonsStep, StepsStep, caseSummary, journeyDone, topicWords, useJourney, useTopicLinks } from '@/components/topic/TopicJourney';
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
  useEffect(() => { if (toTest) router.replace(`${base}?${patchQuery(sp?.toString() || '', { step: 'cases', view: null })}`, { scroll: false }); else if (seg) router.replace(OLD_VIEW[seg] ? `${base}?view=${OLD_VIEW[seg]}` : base, { scroll: false }); }, [seg, base, router, toTest]); // eslint-disable-line react-hooks/exhaustive-deps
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
  // the Test tab puts its one filled button (Run all, Compare) in the head
  const [headSlot, setHeadSlot] = useState<HTMLElement | null>(null);
  const [baselining, setBaselining] = useState(false);
  const keepBaseline = useMutation({ meta: { silent: true }, mutationFn: () => api.post(`/platform/topics/${topicId}/baseline`, {}), onSuccess: () => { setBaselining(false); qc.invalidateQueries({ queryKey: ['topic', topicId] }); } });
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
  const hasRules = ds.length > 0;
  const step = stepOf(sp?.get('step'), view, hasRules);
  const pick = (s: ProductStep) => router.replace(`${base}?step=${s}`, { scroll: false });
  const setup = hasRules && SETUP_STEPS.includes(step); const jstep = (step === 'details' ? 'steps' : step) as JourneyStep;
  const products = Array.from(new Set(((allTopics as any[]) || []).map((x: any) => x.product).filter(Boolean))) as string[];
  const form = (parts: Part[]) => <TopicSettingsForm parts={parts} projectId={projectId} topic={t} canWrite={may} products={products}
    onProduct={v => setProduct.mutate(v)} onSave={v => setSettings.mutate(v)} error={setSettings.error ? String((setSettings.error as any).message) : null} />;
  const cs = caseSummary(cases as any[]);
  // the journey says what is done; until it arrives, what the page already knows
  const done = journey ? (Object.fromEntries(JOURNEY.map(s => [s.id, journey.steps[s.id].done])) as Record<JourneyStep, boolean>) : journeyDone(t, (topicWords(t, links)).length, (reasons as any[]).length, cs.total);
  const st = journey?.state; const baseline = t.settings?.baseline;
  // where it is on its way to live, from the same answer as the steps; publishing alone is not live
  const tone = !st ? 'draft' : st.key === 'live' ? 'pass' : st.key === 'draft' ? 'draft' : 'attn';
  const tabs = [{ key: 'rules', label: 'Rules' }, { key: 'cases', label: 'Test' }, { key: 'approval', label: 'Approval' }, { key: 'golive', label: 'Go live' }, { key: 'setup', label: 'Set up', hidden: !setup }];

  return (
    <div className="page-pad">
      <PageHead title={<EditableName name={t.name} canEdit={may} label="Product name" onSave={async n => { await api.post(`/platform/topics/${topicId}/update`, { name: n }); qc.invalidateQueries({ queryKey: ['topic', topicId] }); }} />}
        status={<>
          {st && <Status tone={tone}>{st.label}</Status>}
          {st?.liveIn && <span className="text-[13px] text-[#525252]">An earlier version is live in {st.liveIn}</span>}
          {st?.waitingOn && <span className="text-[13px] text-[#525252]">Waiting on <b className="font-semibold text-[#161616]">{st.waitingOn}</b></span>}
          {cs.total ? <PassCount pass={cs.pass} total={cs.total} ran={!!cs.run} suffix="cases pass" /> : <span className="text-[13px] text-[#525252]">No cases</span>}
          {/* every run is made as of this date: said wherever the answers are read; today is not worth a word */}
          {t.settings?.decisionDate && <span className="text-[13px] text-[#525252]">Decision date {fmtDate(t.settings.decisionDate)}</span>}
        </>}
        sub={hasRules ? undefined : <EnvLine projectId={projectId} />}
        more={[
          { label: 'Set up', hidden: !hasRules, onClick: () => pick('data') },
          { label: 'Simulation', href: `${base}/simulation` },
          { label: 'Champion and challenger', href: `${base}/challengers` },
          { label: 'Ready to go live?', href: `/p/${projectId}/go-live?product=${encodeURIComponent(t.product || '')}`, hidden: !t.product },
          { label: 'Save as baseline', hidden: !may || !hasRules, onClick: () => { keepBaseline.reset(); setBaselining(true); } },
          { label: 'New product from this', hidden: !canDo('products'), onClick: () => setCloning(true) },
          { label: 'Retire product', danger: true, hidden: !may, onClick: async () => {
            await api.post(`/platform/topics/${topicId}/remove`, {}); qc.invalidateQueries({ queryKey: ['topics', projectId] });
            // Undo brings it back from Deleted items (its rules and flows re-attached)
            toastChanged(`Retired ${t.name}`, { href: '/settings/deleted', label: 'Deleted items' }, async () => { const del = await api.get<any[]>('/tenant/deleted').catch(() => [] as any[]); const hit = del.find((d: any) => d.kind === 'topic' && d.name === t.name); if (hit) await api.post('/tenant/deleted/restore', { ref: hit.ref }); qc.invalidateQueries({ queryKey: ['topics', projectId] }); });
            router.push(`/p/${projectId}/topics`);
          } },
        ]}
        primary={step === 'cases' ? <span ref={setHeadSlot} className="flex" /> : undefined}
        tabs={hasRules ? tabs : undefined} tab={setup ? 'setup' : step} onTab={k => pick(k === 'setup' ? step : k as ProductStep)}
        lifecycle={hasRules ? undefined : <StepBar current={jstep} done={done} onPick={pick} />} />

      {setup && <div className="mb-4"><Segments label="Set up" value={step} onChange={pick} options={[{ value: 'data', label: 'Data' }, { value: 'reasons', label: 'Outcomes & reasons' }, { value: 'steps', label: 'Steps' }, { value: 'details', label: 'Product details' }]} /></div>}
      {step === 'data' && <DataStep projectId={projectId} topic={t} canWrite={may} />}
      {step === 'reasons' && <ReasonsStep projectId={projectId} topic={t} canWrite={may} settings={form(['noReason', 'outputs'])} />}
      {step === 'steps' && <StepsStep topic={t} canWrite={may} settings={hasRules ? undefined : form(['product', 'date'])} onOpenRules={() => pick('rules')} />}
      {step === 'details' && <section className="max-w-[640px]">
        <h2 className="m-0 mb-2 text-[16px] text-[#161616]">Product details</h2>
        {form(['product', 'date'])}
        <div className="mt-3 text-[14px] text-[#525252]"><EnvLine projectId={projectId} /></div>
      </section>}
      {step === 'rules' && <TopicMap projectId={projectId} topic={t} canWrite={may} onAdd={k => { setName(''); setCreating(k); }} onSimulate={() => pick('cases')} />}
      {step === 'cases' && <TestPanel projectId={projectId} topic={t} headSlot={headSlot} onSaveBaseline={may ? () => { keepBaseline.reset(); setBaselining(true); } : undefined} />}
      {step === 'approval' && <TopicRipple projectId={projectId} topic={t} journey={journey} onCases={() => pick('cases')} onGoLive={() => pick('golive')} />}
      {step === 'golive' && <GoLiveStep projectId={projectId} topic={t} journey={journey} onPick={pick} />}
      {hasRules ? <StepMissing step={step} stage={journey?.steps[jstep]} className="mt-6" /> : <NextBar step={jstep} onPick={pick} stage={journey?.steps[jstep]} />}

      {baselining && <Modal title="Save as baseline" onClose={() => setBaselining(false)} onSubmit={() => keepBaseline.mutate()} submitLabel={keepBaseline.isPending ? 'Saving' : 'Save as baseline'} submitDisabled={keepBaseline.isPending} error={keepBaseline.error ? String((keepBaseline.error as any).message) : null}>
        <p className="m-0">Test compares the product with its baseline. The {ds.filter(d => d.kind !== 'flow' && d.status !== 'archived').length} rules are kept as they are now.</p>
        {baseline && <p className="m-0">This replaces the baseline saved {fmtTime(baseline.at)} by {baseline.by}. The old one cannot be brought back.</p>}
      </Modal>}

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
