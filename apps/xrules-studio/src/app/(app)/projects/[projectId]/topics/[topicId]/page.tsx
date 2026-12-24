'use client';
import { toastChanged } from '@/lib/listRemove';
import { appLocale } from '@/lib/locale';
import { Status, PassCount, TabRow } from '@/components/ui/frame';
import { EnvLine } from '@/components/DraftLine';
// One product. With rules: four tabs, Rules · Test · Approval · Go live, and what is set once under "Set up" in the menu.
// A new product is set up in order: a step bar (Data → Outcomes & reasons → Steps → Rules → …) with one screen per step, Back and Next in the head.
import { useEffect, useState } from 'react';
import { useParams, usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { NoView, notYours } from '@/components/layout/NoView';
import { afterGoLive } from '@/lib/after-live';
import { Btn, Modal, Notice, PageHead, fmtTime } from '@/components/pipeline/ui';
import { useCan } from '@/lib/perms';
import { startStep } from '@/lib/product-stage';
import { ProductState, finishedTabs } from '@/components/topic/ProductBar';
import { TestPanel } from '@/components/test/TestPanel';
import { SETUP_STEPS, patchQuery, stepOf, type ProductStep } from '@/lib/product-address';
import { PendingLock } from '@/components/PendingLock';
import { TopicMap } from '@/components/topic/TopicMap';
import { GoLiveNext, GoLiveStep } from '@/components/topic/GoLive';
import { TopicRipple } from '@/components/topic/TopicRipple';
import { NotApprovedLine, NotApprovedStatus } from '@/components/topic/ProductNotApproved';
import { JOURNEY, type JourneyStep, StepBar, StepMissing, DataStep, ReasonsStep, StepsStep, allCases, caseSummary, journeyDone, topicWords, useJourney, useTopicLinks } from '@/components/topic/TopicJourney';
import { useReasons } from '@/components/vocab/ReasonCodes';
import { EditableName } from '@/components/ui/EditableName';
import { ValueCombo } from '@/components/rule/ValueCombo';
import { DecisionDateFrom } from '@/components/rule/Dates';
import { useTerms } from '@/lib/terms';
import { useDevMode } from '@/lib/devmode';
import { NewProductFrom } from '@/components/topic/Library';

// Old tab URLs (/qualify, /tests, /steps, …) land on the map; /approval opens that view; /simulate (now part of Test) opens Test.
const OLD_VIEW: Record<string, string> = { approval: 'approval' };
export default function TopicPage() {
  const { projectId, topicId } = useParams<{ projectId: string; topicId: string }>();
  const pathname = usePathname() || ''; const router = useRouter(); const sp = useSearchParams();
  const base = `/p/${projectId}/topics/${topicId}`;
  const seg = pathname.split('/')[5];
  const toTest = seg === 'simulate' || seg === 'tests' || sp?.get('view') === 'simulate';
  useEffect(() => { if (toTest) router.replace(`${base}?${patchQuery(sp?.toString() || '', { step: 'cases', view: null })}`, { scroll: false }); else if (seg) router.replace(OLD_VIEW[seg] ? `${base}?view=${OLD_VIEW[seg]}` : base, { scroll: false }); }, [seg, base, router, toTest]); // eslint-disable-line react-hooks/exhaustive-deps
  const view = (OLD_VIEW[seg || ''] || sp?.get('view') || 'map') as 'map' | 'approval';
  const qc = useQueryClient(); const canDo = useCan({ projectId });
  const { data: t, error: tErr } = useQuery({ queryKey: ['topic', topicId], queryFn: () => api.get<any>(`/platform/topics/${topicId}`), meta: { page: true } });
  useEffect(() => { try { localStorage.setItem(`xr-last-topic:${projectId}`, topicId); } catch {} }, [projectId, topicId]);
  const { data: allTopics = [] } = useQuery({ queryKey: ['topics', projectId], queryFn: () => api.get<any[]>(`/platform/topics?project_id=${projectId}`) });
  const setProduct = useMutation({ mutationFn: (product: string) => api.post(`/platform/topics/${topicId}/update`, { product }), onSuccess: () => { qc.invalidateQueries({ queryKey: ['topic', topicId] }); qc.invalidateQueries({ queryKey: ['topics', projectId] }); } });
  const setSettings = useMutation({ meta: { failLabel: "Couldn't save" }, mutationFn: (settings: any) => api.post(`/platform/topics/${topicId}/update`, { settings }), onSuccess: () => { qc.invalidateQueries({ queryKey: ['topic', topicId] }); } });
  const [cloning, setCloning] = useState(false);
  // a product that answers callers cannot be retired: the page says why
  const retire = useMutation({ meta: { silent: true }, mutationFn: () => api.post(`/platform/topics/${topicId}/remove`, {}), onSuccess: () => {
    afterGoLive(qc, projectId); const name = t?.name;
    // Undo brings it back from Deleted items (its rules and flows re-attached)
    toastChanged(`Retired ${name}`, { href: '/settings/deleted', label: 'Deleted items' }, async () => { const del = await api.get<any[]>('/tenant/deleted').catch(() => [] as any[]); const hit = del.find((d: any) => d.kind === 'topic' && d.name === name); if (hit) await api.post('/tenant/deleted/restore', { ref: hit.ref }); afterGoLive(qc, projectId); });
    router.push(`/p/${projectId}/topics`);
  } });
  // the Test tab puts its one filled button (Run all cases, Compare) in the head
  const [headSlot, setHeadSlot] = useState<HTMLElement | null>(null);
  const [baselining, setBaselining] = useState(false);
  const keepBaseline = useMutation({ meta: { silent: true }, mutationFn: () => api.post(`/platform/topics/${topicId}/baseline`, {}), onSuccess: () => { setBaselining(false); qc.invalidateQueries({ queryKey: ['topic', topicId] }); } });
  const { data: links } = useTopicLinks(t);
  const { data: reasons = [] } = useReasons(projectId);
  const { data: cases = [] } = useQuery({ queryKey: ['topic-tests', topicId], queryFn: () => api.get<any[]>(`/platform/tests/target/topic/${topicId}`) });
  const items: any[] = t?.decisions || [];
  const journey = useJourney(topicId, [t?.updatedAt, ...items.map(d => `${d.id}${d.updatedAt}${d.status}${d.reviewState}`), ...(cases as any[]).map(c => `${c.id}${c.lastStatus}`)].join());
  if (notYours(tErr)) return <NoView says={notYours(tErr)!} />;
  if (!t) return null;
  const ds: any[] = items;
  const may = canDo('products', 'edit', { product: t.product, topicId });
  // what was sent for approval stays as it was sent (the server refuses the rest); its cases and its baseline may still change
  const waits = !!t.approval?.review; const mayEdit = may && !waits;
  const hasRules = ds.length > 0;
  const imported = !!(t.settings?.migration || t.settings?.migrationCompare);
  // without a tab in the address: the one the person's team works on; a rule or a search in the address belongs to Rules
  const step = stepOf(sp?.get('step'), view, hasRules, ['find', 'failing', 'show', 'map'].some(k => sp?.get(k)) ? 'rules' : startStep((area, act) => canDo(area, act, { product: t.product, topicId })));
  const pick = (s: ProductStep) => router.replace(`${base}?step=${s}`, { scroll: false });
  const setup = hasRules && SETUP_STEPS.includes(step); const jstep = (step === 'details' ? 'steps' : step) as JourneyStep;
  // a new product goes through its steps in order: Next is never blocked, what a step still misses is said under it
  const at = JOURNEY.findIndex(s => s.id === jstep); const prev = hasRules ? undefined : JOURNEY[at - 1]; const next = hasRules ? undefined : JOURNEY[at + 1];
  const products = Array.from(new Set(((allTopics as any[]) || []).map((x: any) => x.product).filter(Boolean))) as string[];
  const form = (parts: Part[]) => <TopicSettingsForm parts={parts} projectId={projectId} topic={t} canWrite={mayEdit} products={products}
    onProduct={v => setProduct.mutate(v)} onSave={v => setSettings.mutate(v)} error={setSettings.error ? String((setSettings.error as any).message) : null} />;
  const cs = caseSummary(cases as any[]);
  // the journey says what is done; until it arrives, what the page already knows
  const done = journey ? (Object.fromEntries(JOURNEY.map(s => [s.id, journey.steps[s.id].done])) as Record<JourneyStep, boolean>) : journeyDone(t, (topicWords(t, links)).length, (reasons as any[]).length, cs.total);
  const st = journey?.state; const baseline = t.settings?.baseline;
  // where it is on its way to live, from the same answer as the steps; publishing alone is not live
  const tone = !st ? 'draft' : st.key === 'live' ? 'pass' : st.key === 'draft' ? 'draft' : 'attn';
  const finished = finishedTabs(journey);
  const changesSaid = hasRules && step !== 'approval' && !!t.approval?.changed && !!t.approval.changes?.length;   // the line under the name says what changed
  const tabs = [{ key: 'rules', label: 'Rules' }, { key: 'cases', label: 'Test', count: cs.total || undefined }, { key: 'approval', label: 'Approval' }, { key: 'golive', label: 'Go live' }, { key: 'setup', label: 'Set up', hidden: !setup }].map(x => ({ ...x, done: finished.includes(x.key) }));
  // the product's own cases (the Test tab) and those of its rules: the number the list of products and a release give
  const all = allCases(cs, ds);
  // from the rules the way goes to the cases until every one passes, then to sending what changed
  const unsent = !waits && (!!t.approval?.changed || ds.some(d => !['published', 'archived'].includes(String(d.status).toLowerCase()) && d.reviewState !== 'PENDING'));
  const toSend = unsent && !!journey?.may.submit && cs.total > 0 && cs.pass === cs.total;
  const primary = step === 'cases' ? <span ref={setHeadSlot} className="flex" /> : next ? <Btn onClick={() => pick(next.id)}>Next: {next.label}</Btn>
    : step === 'rules' ? (toSend ? <Btn onClick={() => pick('approval')}>Send for approval</Btn> : <Btn onClick={() => pick('cases')}>Test</Btn>)
    : step === 'golive' && hasRules ? <GoLiveNext journey={journey} onPick={pick} /> : undefined;

  return (
    <div className="page-pad">
      <PageHead title={<EditableName name={t.name} canEdit={mayEdit} label="Product name" onSave={async n => { await api.post(`/platform/topics/${topicId}/update`, { name: n }); qc.invalidateQueries({ queryKey: ['topic', topicId] }); }} />}
        status={<>
          {st && !hasRules && <Status tone={tone}>{st.label}</Status>}
          {hasRules && journey && <ProductState journey={journey} waits={waits} brief={step === 'golive'} />}
          {hasRules && !changesSaid && <NotApprovedStatus approval={t.approval} onOpen={() => pick('approval')} />}
          {st?.waitingOn && !hasRules && !waits && <span className="text-[13px] text-[#525252]">Waiting on <b className="font-semibold text-[#161616]">{st.waitingOn}</b></span>}
          {all.total ? <span title={all.total > cs.total ? `${cs.total} of the product, ${all.total - cs.total} of its rules` : undefined}><PassCount pass={all.pass} total={all.total} ran={!!all.run} suffix="cases pass" /></span> : <span className="text-[13px] text-[#525252]">No cases</span>}
          {/* every run is made as of this date: said wherever the answers are read; today is not worth a word */}
          {t.settings?.decisionDate && <span className="text-[13px] text-[#525252]">Decision date {fmtDate(t.settings.decisionDate)}</span>}
        </>}
        sub={!hasRules ? <EnvLine projectId={projectId} /> : changesSaid ? <NotApprovedLine approval={t.approval} onOpen={() => pick('approval')} /> : undefined}
        more={[
          { label: 'Set up', hidden: !hasRules, onClick: () => pick('data') },
          { label: 'Simulation', href: `${base}/simulation` },
          { label: 'Champion and challenger', href: `${base}/challengers` },
          { label: 'Beside the old system', href: `${base}/beside` },
          { label: 'Import report', href: `/projects/import?project=${projectId}&product=${topicId}`, hidden: !imported },
          { label: 'Ready to go live?', href: `/p/${projectId}/go-live?product=${encodeURIComponent(t.product || '')}`, hidden: !t.product },
          { label: 'Save as baseline', hidden: !may || !hasRules, onClick: () => { keepBaseline.reset(); setBaselining(true); } },
          { label: 'New product from this', hidden: !canDo('products'), onClick: () => setCloning(true) },
          { label: 'Retire product', danger: true, hidden: !mayEdit, disabled: retire.isPending, onClick: () => retire.mutate() },
        ]}
        actions={hasRules ? (step === 'rules' && toSend && <Btn kind="tertiary" onClick={() => pick('cases')}>Test</Btn>) : <>{prev && <Btn kind="ghost" onClick={() => pick(prev.id)}>Back: {prev.label}</Btn>}{step === 'cases' && next && <Btn kind="tertiary" onClick={() => pick(next.id)}>Next: {next.label}</Btn>}</>}
        primary={primary}
        tabs={hasRules ? tabs : undefined} tab={setup ? 'setup' : step} onTab={k => pick(k === 'setup' ? step : k as ProductStep)}
        lifecycle={hasRules ? undefined : <StepBar current={jstep} done={done} onPick={pick} />} />
      {waits && <PendingLock projectId={projectId} targetType="topic" targetId={topicId} />}
      {retire.error && <div className="mb-4" role="alert"><Notice kind="error">{`${t.name} was not retired: ${String((retire.error as any).message)}`}</Notice></div>}

      {setup && <nav aria-label="Set up" className="mb-4"><TabRow tab={step} onTab={k => pick(k as ProductStep)} tabs={[{ key: 'data', label: 'Data' }, { key: 'reasons', label: 'Outcomes & reasons' }, { key: 'steps', label: 'Steps' }, { key: 'details', label: 'Product details' }]} /></nav>}
      {step === 'data' && <DataStep projectId={projectId} topic={t} canWrite={may} />}
      {step === 'reasons' && <ReasonsStep projectId={projectId} topic={t} canWrite={mayEdit} settings={form(['noReason', 'outputs'])} />}
      {step === 'steps' && <StepsStep topic={t} canWrite={mayEdit} settings={hasRules ? undefined : form(['product', 'date'])} onOpenRules={() => pick('rules')} />}
      {step === 'details' && <section>
        <h2 className="m-0 mb-2 text-[16px] text-[#161616]">Product details</h2>
        {form(['product', 'date'])}
        <div className="mt-3 text-[14px] text-[#525252]"><EnvLine projectId={projectId} /></div>
      </section>}
      {step === 'rules' && <TopicMap projectId={projectId} topic={t} now={journey?.items} canWrite={mayEdit} canTest={may} onSimulate={() => pick('cases')} />}
      {step === 'cases' && <TestPanel projectId={projectId} topic={t} canWrite={may} headSlot={headSlot} onSaveBaseline={may ? () => { keepBaseline.reset(); setBaselining(true); } : undefined} />}
      {step === 'approval' && <TopicRipple projectId={projectId} topic={t} journey={journey} onCases={() => pick('cases')} onGoLive={() => pick('golive')} />}
      {step === 'golive' && <GoLiveStep projectId={projectId} topic={t} journey={journey} onPick={pick} />}
      {/* the Approval step says itself what is missing and who it waits for */}
      {(!hasRules || step !== 'approval') && <StepMissing step={step} stage={journey?.steps[jstep]} className="mt-6" />}

      {baselining && <Modal title="Save as baseline" onClose={() => setBaselining(false)} onSubmit={() => keepBaseline.mutate()} submitLabel={keepBaseline.isPending ? 'Saving' : 'Save as baseline'} submitDisabled={keepBaseline.isPending} error={keepBaseline.error ? String((keepBaseline.error as any).message) : null}>
        <p className="m-0">Test compares the product with its baseline. The {ds.filter(d => d.kind !== 'flow' && d.status !== 'archived').length} rules are kept as they are now.</p>
        {baseline && <p className="m-0">This replaces the baseline saved {fmtTime(baseline.at)} by {baseline.by}. The old one cannot be brought back.</p>}
      </Modal>}

      {cloning && <NewProductFrom topic={t} onClose={() => setCloning(false)} onMade={id => { setCloning(false); qc.invalidateQueries({ queryKey: ['topics', projectId] }); router.push(`/p/${projectId}/topics/${id}`); }} />}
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
  const out = (k: 'decision' | 'result' | 'reasons' | 'reasonText', title: string) => (
    field(`tp-out-${k}`, title, <>
      {canWrite ? <ValueCombo block id={`tp-out-${k}`} className={box} value={o[k] ? label(o[k]) : ''} placeholder="No field" ariaLabel={title} values={words} onChange={v => onSave({ outputs: { [k]: pathOf(v) } })} /> : show(o[k] && label(o[k]), 'No field')}
    </>)
  );
  return (
    <div className="list-box p-4 text-[14px]"><div className="max-w-[640px] space-y-6">
          {parts.includes('product') && <section className="space-y-3">
            {field("tp-product", "Product", <>{canWrite ? <ValueCombo block id="tp-product" className={box} value={topic.product || ''} placeholder="None" ariaLabel="Product" values={products} onChange={onProduct} /> : show(topic.product, 'None')}</>)}
          </section>}
          {parts.includes('date') && <section className="space-y-3">
            {field("tp-asof", "Decision date (blank = today)", <>{canWrite
              ? <input id="tp-asof" className={`${box} tabular-nums`} placeholder="Today" value={d ?? (settings.decisionDate || '')} onChange={e => setD(e.target.value)} onBlur={commit} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); commit(); } if (e.key === 'Escape') { e.stopPropagation(); setD(null); } }} />
              : show(settings.decisionDate && fmtDate(settings.decisionDate), 'Today')}</>)}
            <DecisionDateFrom terms={terms} value={settings.decisionDateField} label={label} canWrite={canWrite} onChange={v => onSave({ decisionDateField: v })} />
          </section>}
          {parts.includes('noReason') && <section className="space-y-3">
            {field("tp-nr-outcome", "Outcome", <>{canWrite ? <ValueCombo block id="tp-nr-outcome" className={box} value={nr.outcome || ''} placeholder="Approve" ariaLabel="Outcome when no reason is given" values={(topic.outcomes || []).map((x: any) => x.name).concat(OUTS.filter(x => !(topic.outcomes || []).some((y: any) => y.name === x)))} onChange={v => onSave({ noReason: { outcome: v } })} /> : show(nr.outcome, 'Approve')}</>)}
            {field("tp-nr-code", "Final reason", <>{canWrite ? <ValueCombo block id="tp-nr-code" className={box} value={nr.code || ''} placeholder="None" ariaLabel="Reason given when no reason is raised" values={(catalogue as any[]).map((x: any) => x.code)} onChange={v => onSave({ noReason: { code: v } })} /> : show(nr.code && `${nr.code} · ${(catalogue as any[]).find((x: any) => x.code === nr.code)?.text || ''}`, 'None')}</>)}
          </section>}
          {parts.includes('outputs') && dev && <section className="space-y-3"><h3 className="text-[14px] font-semibold text-[#161616]">Field names in the answer</h3>
            {out('decision', 'Outcome')}{out('result', 'Outcome sent as')}{out('reasons', 'Reasons')}{out('reasonText', 'Reason text')}
          </section>}
          {error && <div className="text-[#da1e28]">{error}</div>}
    </div></div>
  );
}
