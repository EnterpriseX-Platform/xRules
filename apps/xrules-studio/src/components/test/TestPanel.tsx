'use client';
// The Test tab of a product or a rule, two views: Cases (the saved cases, failing first, or an input of your own) and
// Compare (what a change does to the answers). On a product everything runs the whole product; on a rule the product's cases
// still run the product, while the rule's own cases and typed values run the rule alone.
import { useMemo } from 'react';
import Link from 'next/link';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useTerms } from '@/lib/terms';
import { Btn, Notice } from '@/components/pipeline/ui';
import { PassCount, WorkArea } from '@/components/ui/frame';
import { HeadButton, OWN, TopicTests } from '@/components/topic/TopicTests';
import { topicWords, useTopicLinks } from '@/components/topic/TopicJourney';
import { leafPaths, madeBy, productFields, strip } from '@/lib/product-test';
import { TestSheet, useTestCases } from './TestSheet';
import { inputFieldsOf, outputFieldsOf, type Field } from './FieldsEditor';
import { ComparePanel, type SCase } from './ComparePanel';
import { Segments } from './Segments';
import { TryOwnBody, TryOwnButtons, useTryOwn } from './TryOwn';
import { useTestAddress } from './kept';

const expOf = (c: any) => (Array.isArray(c.expectations) ? c.expectations : []).filter((e: any) => e?.kind === 'equals' && e.path && e.path !== '$').map((e: any) => ({ path: strip(e.path), value: e.value }));

export function TestPanel({ projectId, rule, topic, canWrite = true, canWriteProduct = canWrite, headSlot, onSaveBaseline }: { projectId: string; rule?: any; topic?: any;
  /** may add and change cases; everyone may run them */ canWrite?: boolean;
  /** the same for the product's cases on the page of a rule: a scorecard belongs to the models, its product does not */ canWriteProduct?: boolean;
  /** the place in the page's head for this tab's one filled button; without it the button is in the toolbar */ headSlot?: HTMLElement | null; onSaveBaseline?: () => void }) {
  const { label } = useTerms(projectId); const qc = useQueryClient(); const addr = useTestAddress();
  const topicId: string | undefined = rule ? rule.topicId || undefined : topic?.id;
  // the rules of a product that can be compared version against version
  const rules: any[] = useMemo(() => (topic?.decisions || []).filter((d: any) => d.kind !== 'flow'), [topic]);

  // one source of cases: a rule in a product uses the product's cases (what Definition counts); its own cases follow
  const { data: topicCases = [], isFetched: topicKnown } = useTestCases('topic', topicId);
  const { data: ruleCases = [], isFetched: ruleKnown } = useTestCases('rule', rule?.id);
  const casesKnown = (!topicId || topicKnown) && (!rule || ruleKnown);
  // a recorded decision this person may not read has no values here: there is nothing to compare it with
  const saved: SCase[] = useMemo(() => [
    ...(topicCases as any[]).filter(c => !c._removed && !c.inputHidden).map(c => ({ id: c.id, name: c.name, input: c.input || {}, scope: 'topic' as const, expect: expOf(c), status: c.lastStatus })),
    ...(ruleCases as any[]).filter(c => !c._removed).map(c => ({ id: c.id, name: c.name, input: c.input || {}, scope: 'rule' as const, expect: expOf(c), status: c.lastStatus })),
  ], [topicCases, ruleCases]);

  const { data: links } = useTopicLinks(topic);
  const fields: Field[] = useMemo(() => {
    if (!rule) return productFields(rules.map(r => ({ inputs: inputFieldsOf(r), outputs: madeBy(r) })), topic ? topicWords(topic, links).filter(w => !w.dataset).map(w => w.id) : [], saved);
    const out = [...inputFieldsOf(rule)]; saved.forEach(c => leafPaths(c.input).forEach(name => { if (!out.some(f => f.name === name)) out.push({ name }); })); return out;
  }, [rule, rules, topic, links, saved]);

  const own = useTryOwn({ projectId, ...(rule ? { ruleId: rule.id } : { topicId }) });
  const names = ((rule ? ruleCases : topicCases) as any[]).filter(c => !c._removed).map(c => c.name);
  const try_ = { title: rule && topicId ? 'Your own input, this rule alone' : 'Your own input', actions: <TryOwnButtons own={own} />, body: <TryOwnBody own={own} fields={fields} label={label} decisions={topic?.decisions} names={names} canKeep={canWrite} /> };

  // a rule's own cases, run with the rule alone
  const runRule = useMutation({ meta: { silent: true }, mutationFn: () => api.post(`/platform/tests/target/rule/${rule.id}/run`, {}), onSuccess: () => { qc.invalidateQueries({ queryKey: ['test-sheet', 'rule', rule.id] }); qc.invalidateQueries({ queryKey: ['case-runs'] }); } });
  const ownCases = rule ? saved.filter(c => c.scope === 'rule') : [];
  const sheet = rule && <TestSheet targetType="rule" targetId={rule.id} inputs={inputFieldsOf(rule)} outputs={outputFieldsOf(rule)} projectId={projectId} canWrite={canWrite} hideRun />;

  const switcher = <Segments label="Test view" value={addr.compare ? 'compare' : 'cases'} options={[{ value: 'cases', label: 'Cases' }, { value: 'compare', label: 'Compare' }]}
    onChange={v => addr.set({ compare: v === 'cases' ? null : topic ? 'baseline' : 'rule', case: null, ...(v === 'cases' && { rule: null, now: null, with: null, data: null }) })} />;

  // many rows at once: the simulation of the product (Compare has its own link)
  const views = topic ? <>{switcher}<Link href={`/p/${projectId}/topics/${topicId}/simulation`} className="h-10 px-4 inline-flex items-center text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8] hover:no-underline">Simulation</Link></> : switcher;

  if (addr.compare) return <ComparePanel projectId={projectId} rule={rule} topic={topic} rules={rules} saved={saved} casesKnown={casesKnown} own={own} fields={fields} label={label} switcher={switcher} headSlot={headSlot} onSaveBaseline={onSaveBaseline} />;
  const failed = runRule.error ? <div className="mb-4"><Notice kind="error">{String((runRule.error as any).message)}</Notice></div> : null;

  if (topicId) return (
    <div className="space-y-8">
      <TopicTests projectId={projectId} topicId={topicId} canWrite={canWriteProduct} address own={try_} switcher={views} headSlot={headSlot} decisions={topic?.decisions} onRun={ownCases.length ? () => runRule.mutate() : undefined}
        outputs={(topic?.decisions || (rule ? [rule] : [])).flatMap(madeBy).map((n: string) => ({ path: n, name: n }))} />
      {failed}
      {rule && ownCases.length > 0 && <section><h2 className="m-0 mb-2 text-[16px] text-[#161616]">Cases of this rule alone</h2>{sheet}</section>}
    </div>
  );
  // a rule that is in no product has only its own cases
  const open = addr.caseId === OWN; const ran = ownCases.filter(c => c.status && c.status !== 'PENDING');
  return (
    <section aria-label="Cases">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 min-h-12 pb-2">{switcher}
        <span className="flex-1">{ownCases.length > 0 && <PassCount pass={ran.filter(c => c.status === 'PASS').length} total={ownCases.length} ran={ran.length > 0} />}</span>
        <button type="button" aria-pressed={open} className={`h-10 px-4 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8] ${open ? 'bg-[#e0e0e0]' : ''}`} onClick={() => addr.set({ case: open ? null : OWN })}>Try your own input</button>
        {ownCases.length > 0 && <HeadButton slot={headSlot}><Btn disabled={runRule.isPending} onClick={() => runRule.mutate()}>{runRule.isPending ? 'Running' : 'Run all cases'}</Btn></HeadButton>}
      </div>
      {failed}
      <WorkArea width={400} asideTitle={try_.title} asideKey={open ? OWN : undefined} asideActions={try_.actions} onClose={() => addr.set({ case: null })} aside={open && try_.body}>{sheet}</WorkArea>
    </section>
  );
}
