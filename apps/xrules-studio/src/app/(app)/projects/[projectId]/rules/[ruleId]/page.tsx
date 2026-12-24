'use client';
// One rule: the editor at full width with the product's case results one press away, its Test tab and its history. What is
// set once (API address, schemas, tags) or only looked up is under Details in the "..." menu.
import { useCallback, useEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useParams, usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useCan, useEnvironment, usePerms } from '@/lib/perms';
import { ruleRights } from '@/lib/review-area';
import { useAuth } from '@/lib/store';
import { rememberTopic } from '@/lib/carry';
import { browserPath } from '@/lib/tenant-path';
import { forgetUndo, toastRemoved, toastChanged } from '@/lib/listRemove';
import { compareWith, liveVersion, ruleHref, ruleState, ruleView, type RuleTab } from '@/lib/rule-page';
import { rulesApi, api } from '@/lib/api';
import { PageContent } from '@/components/layout/AppShell';
import { NoView, notYours } from '@/components/layout/NoView';
import { Empty, Status, WorkArea } from '@/components/ui/frame';
import { EditableName } from '@/components/ui/EditableName';
import { Btn, Modal, Notice, PageHead, Panel } from '@/components/pipeline/ui';
import { kindName } from '@/lib/kinds';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { headState } from '@/lib/rule-status';
import { useJourney } from '@/components/topic/TopicJourney';
import { GoLive } from '@/components/GoLive';
import { PendingLock } from '@/components/PendingLock';
import { TestPanel } from '@/components/test/TestPanel';
import { TestBadge } from '@/components/test/TestBadge';
import { CasePanel, useCaseRuns } from '@/components/test/CasePanel';
import { RuleDetails } from '@/components/rule/RuleDetails';
import { keepDates } from '@/components/rule/lineDates';
import { RuleHistory } from '@/components/rule/RuleHistory';
import { DecisionTableView } from '@/components/rule/DecisionTableView';
import { lineSave, sameValue } from '@/components/rule/lineSave';
import { TreeDesigner } from '@/components/rule/TreeDesigner';
import { ScriptingDesigner } from '@/components/rule/ScriptingDesigner';
import { CalcDesigner } from '@/components/rule/CalcDesigner';
import { LookupDesigner } from '@/components/rule/LookupDesigner';
import { AIAgentDesigner } from '@/components/rule/AIAgentDesigner';
import { ScorecardDesigner } from '@/components/rule/ScorecardDesigner';
import { RuleFlowDesigner } from '@/components/rule/RuleFlowDesigner';
import { Locked, ReadOnly, useReadOnly } from '@/components/rule/ReadOnly';

const MonacoEditor = dynamic(() => import('@monaco-editor/react'), { ssr: false });

/** What this person may do with this rule: its area, its product and its own id decide. */
function useRuleRights(rule: any, projectId: string) {
  const can = useCan({ projectId: rule?.projectId || projectId });
  const rights = ruleRights(rule, can);
  const { data: topic } = useQuery({ queryKey: ['topic', rule?.topicId], queryFn: () => api.get<any>(`/platform/topics/${rule.topicId}`), enabled: rights.mayOpen });
  return { topic, ...rights };
}

export default function RuleDetailPage() {
  const { projectId, ruleId } = useParams<{ projectId: string; ruleId: string }>();
  const { data: rule, isLoading, error: loadError } = useQuery({ queryKey: ['rule', ruleId], queryFn: () => rulesApi.get(ruleId), retry: false });
  useEffect(() => { if (rule?.topicId) rememberTopic(projectId, rule.topicId); }, [projectId, rule?.topicId]);
  const closed = notYours(loadError); if (closed) return <NoView says={closed} />;
  if (loadError) return <PageContent><Empty boxed action={<Link href={`/p/${projectId}/rules`}>Rules</Link>}>This rule is not there or you have no access to its project</Empty></PageContent>;
  if (isLoading || !rule) return <PageContent><div className="h-9 w-64 bg-[#e0e0e0] mb-4" /><div className="h-64 bg-white" /></PageContent>;
  // another rule starts clean: its own save count, its own Test tab
  return <PageContent><RulePage key={rule.id} rule={rule} projectId={projectId} /></PageContent>;
}

/** Bring line n of the open editor into view and mark it; the editor may still be loading. Returns what stops and unmarks it. */
function showLine(n: string): () => void {
  let tries = 0; let marked: HTMLElement | null = null;
  const t = setInterval(() => {
    const el = document.querySelector<HTMLElement>(`[data-row="${CSS.escape(n)}"]`);
    if (el || ++tries > 30) clearInterval(t);
    if (el) { marked = el; el.scrollIntoView({ block: 'center' }); el.style.outline = '2px solid #0f62fe'; el.style.outlineOffset = '-2px'; }
  }, 200);
  return () => { clearInterval(t); if (marked) { marked.style.outline = ''; marked.style.outlineOffset = ''; } };
}

function RulePage({ rule, projectId }: { rule: any; projectId: string }) {
  const qc = useQueryClient(); const router = useRouter(); const pathname = usePathname() || ''; const sp = useSearchParams();
  const { topic, mayOpen, mayEdit, maySubmit, mayCases } = useRuleRights(rule, projectId);
  const me = useAuth(s => s.user);
  // the tab, the open case, the line and the versions compared are in the address: /p/{project}/rules/{rule}/{tests|versions}
  const base = `/p/${projectId}/rules/${rule.id}`;
  const { tab, details } = ruleView(pathname.split('/')[5] || sp?.get('tab'), sp?.get('details'));
  const go = (to: RuleTab, set: Record<string, string | number | null> = {}) => router.replace(ruleHref(base, to, sp, set), { scroll: false });
  const line = tab === 'definition' ? sp?.get('line') || '' : ''; const caseId = sp?.get('case');
  // ?line=N (from a failing case, an approval or Find)
  const unmark = useRef<(() => void) | null>(null);
  const toLine = useCallback((n: string) => { unmark.current?.(); unmark.current = n ? showLine(n) : null; }, []);
  useEffect(() => { toLine(line); return () => { unmark.current?.(); unmark.current = null; }; }, [line, toLine]);
  // Undo of a removal re-mounts the editor so it shows the restored definition
  const [defRev, setDefRev] = useState(0);
  useEffect(() => { const f = () => setDefRev(n => n + 1); window.addEventListener('xrules:def-restored', f); return () => window.removeEventListener('xrules:def-restored', f); }, []);
  // the product's cases run again after each save, whichever tab is open by then
  const [saves, setSaves] = useState(0);
  const runs = useCaseRuns({ projectId, topicId: rule.topicId, saves, changedAt: rule.updatedAt });
  const passes = runs.cases.length > 0 && !runs.running && !runs.stale && runs.cases.every(c => c.lastStatus === 'PASS');
  // the rule has the full width until the case results are asked for, or a case is in the address
  const [beside, setBeside] = useState(() => { try { return localStorage.getItem(BESIDE) === 'open'; } catch { return false; } });
  const showResults = (on: boolean) => { setBeside(on); try { if (on) localStorage.setItem(BESIDE, 'open'); else localStorage.removeItem(BESIDE); } catch {} if (!on && caseId) go('definition', { case: null }); };
  const [saved, setSaved] = useState<SaveState>(null);
  // Test is loaded when first opened, then kept so what was typed survives switching tabs
  const [tested, setTested] = useState(tab === 'test'); useEffect(() => { if (tab === 'test') setTested(true); }, [tab]);
  const [testSlot, setTestSlot] = useState<HTMLElement | null>(null);

  // approved is not live: a release may hold an older version
  const now = useJourney(rule.topicId || '', `${rule.version}${rule.status}${rule.reviewState}`)?.items?.find(x => x.id === rule.id);
  // read-only: waiting for approval, locked, or not this person's to change (the server refuses the same)
  // a lock binds everybody but the person who set it
  const lockedOut = !!rule.locked && rule.lockedById !== (me as any)?.id;
  const readOnly = rule.reviewState === 'PENDING' || lockedOut || !mayEdit;
  const editor = <ReadOnly when={readOnly} fields={false}><DefinitionTab key={defRev} rule={rule} projectId={projectId} onSaved={() => setSaves(n => n + 1)} onState={setSaved} /></ReadOnly>;
  const compare = async () => {
    const vs = ((await qc.fetchQuery({ queryKey: ['rule-versions', rule.id], queryFn: () => rulesApi.versions(rule.id) }).catch(() => [])) as any[]) || [];
    const from = compareWith(rule.version, vs, String(rule.status).toLowerCase() === 'published' ? undefined : rule.version);
    go('versions', from ? { from, to: rule.version } : {});
  };
  const num = (k: string) => { const n = Number(sp?.get(k)); return Number.isInteger(n) && n > 0 ? n : undefined; };
  return (<>
    <RuleHead rule={rule} projectId={projectId} mayOpen={mayOpen} now={now} readOnly={readOnly} mayEdit={mayEdit} maySubmit={maySubmit} tab={tab} onTab={go}
      onDetails={() => go(tab, { details: 'about' })} onCompare={compare} testSlot={setTestSlot} passes={passes}
      note={<>{tab === 'definition' && rule.topicId && <CaseCount runs={runs} onOpen={() => showResults(true)} />}{saved && <span role="status" className={`text-[13px] ${saved === 'Not saved' ? 'text-[#da1e28]' : 'text-[#525252]'}`}>{saved}</span>}</>} />
    {rule.reviewState === 'PENDING' && <PendingLock projectId={projectId} targetType="rule" targetId={rule.id} />}

    {tab === 'definition' && (!rule.topicId ? editor : (
      <WorkArea width={360} asideTitle="Case results" closable="rule-results" open={beside || !!caseId} onOpenChange={showResults} asideKey={caseId || 'list'}
        asideActions={<button type="button" disabled={runs.running || !runs.cases.length} onClick={runs.run} className="h-8 px-3 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8] disabled:text-[#8d8d8d] disabled:hover:bg-transparent">{runs.running ? 'Running' : 'Run'}</button>}
        aside={<div onClickCapture={e => {
          // the line already in the address, pressed again after scrolling away
          const a = (e.target as HTMLElement).closest('a'); const to = a && new URL(a.href, window.location.href);
          if (to && line && to.pathname.endsWith(`/rules/${rule.id}`) && to.searchParams.get('line') === line) toLine(line);
        }}>
          <CasePanel projectId={projectId} topicId={rule.topicId} rule={rule} decisions={topic?.decisions} runs={runs} caseId={caseId} onOpen={id => go('definition', { case: id })} onCases={() => go('test')} />
        </div>}>{editor}</WorkArea>
    ))}
    {(tested || tab === 'test') && <div className={tab === 'test' ? '' : 'hidden'}><TestPanel projectId={projectId} rule={rule} canWrite={mayEdit} canWriteProduct={mayCases} headSlot={testSlot} /></div>}
    {tab === 'versions' && <RuleHistory rule={rule} projectId={projectId} live={now?.live} from={num('from')} to={num('to')} onCompare={x => go('versions', x ? { from: x.from, to: x.to } : { from: null, to: null })} />}
    {details && <RuleDetails rule={rule} projectId={projectId} part={details} readOnly={readOnly} onPart={p => go(tab, { details: p })} onClose={() => go(tab)} />}
  </>);
}

const BESIDE = 'xrules:rule-results';
type SaveState = 'Saving' | 'Saved' | 'Not saved' | null;
/** How the product's cases stand with this rule as it is now; a press shows them beside the rule. */
function CaseCount({ runs, onOpen }: { runs: ReturnType<typeof useCaseRuns>; onOpen: () => void }) {
  const total = runs.cases.length; if (!total) return null;
  const fail = runs.cases.filter(c => c.lastStatus === 'FAIL' || c.lastStatus === 'ERROR').length; const ran = runs.cases.some(c => c.lastStatus && c.lastStatus !== 'PENDING');
  return <button type="button" onClick={onOpen} className={`text-[13px] tabular-nums hover:underline ${fail && !runs.running ? 'text-[#da1e28]' : 'text-[#525252]'}`}>{runs.running ? `Running ${total} case${total === 1 ? '' : 's'}` : !ran ? `${total} case${total === 1 ? '' : 's'}, not run yet` : fail ? `${fail} of ${total} cases fail` : `${total} case${total === 1 ? '' : 's'} pass`}</button>;
}

/** A second way to send, drawn beside the page's one filled button. */
const OUTLINED = '[&_:is(button,a)]:!bg-white [&_:is(button,a)]:!text-[#0f62fe] [&_:is(button,a)]:!shadow-[inset_0_0_0_1px_#c6c6c6]';
function RuleHead({ rule, projectId, mayOpen, now, readOnly, mayEdit, maySubmit, tab, onTab, onDetails, onCompare, testSlot, passes, note }: {
  rule: any; projectId: string; /** the product of the rule can be opened */ mayOpen: boolean; /** what is approved and what callers get, from the journey of the product */ now?: { approved: number | null; live: number | null }; readOnly: boolean; mayEdit: boolean; maySubmit: boolean; tab: RuleTab; onTab: (t: RuleTab) => void;
  onDetails: () => void; onCompare: () => void; /** where the Test tab puts its own button */ testSlot: (el: HTMLElement | null) => void;
  /** every case of the product passes with the rule as it is now */ passes: boolean; /** after the state: the cases, and whether the last change is saved */ note?: React.ReactNode;
}) {
  const qc = useQueryClient(); const perms = usePerms(); const me = useAuth(s => s.user);
  const st = String(rule.status).toLowerCase(); const pending = rule.reviewState === 'PENDING';
  const again = () => { qc.invalidateQueries({ queryKey: ['rule', rule.id] }); if (rule.topicId) qc.invalidateQueries({ queryKey: ['topic', rule.topicId] }); };
  const publish = useMutation({ mutationFn: () => rulesApi.publish(rule.id), onSuccess: () => qc.invalidateQueries({ queryKey: ['rule', rule.id] }) });
  // models (scorecards, model calls): Validation signs off before the approver decides
  const { data: revs = [] } = useQuery({ queryKey: ['reviews', projectId], queryFn: () => api.get<any[]>(`/platform/reviews?project_id=${projectId}`), enabled: pending });
  const state = ruleState(rule, !!(revs as any[]).find(r => r.targetId === rule.id && r.status === 'PENDING')?.signedOffAt);
  // a draft of a rule that was approved can be thrown away: the rule goes back to the approved version
  const { data: versions = [] } = useQuery({ queryKey: ['rule-versions', rule.id], queryFn: () => rulesApi.versions(rule.id), staleTime: 30_000 });
  const approved = liveVersion(versions as any[]); const [discard, setDiscard] = useState(false);
  const env = useEnvironment(); const head = headState(rule, versions as any[], now, env.production);
  const drop = useMutation({ mutationFn: () => api.post<any>(`/rules/${rule.id}/discard-draft`, {}), onSuccess: async () => {
    setDiscard(false); qc.invalidateQueries({ queryKey: ['rule-versions', rule.id] }); if (rule.topicId) qc.invalidateQueries({ queryKey: ['topic', rule.topicId] });
    await qc.invalidateQueries({ queryKey: ['rule', rule.id] }); window.dispatchEvent(new CustomEvent('xrules:def-restored'));   // the editor shows the approved version again
  } });
  const lock = useMutation({ meta: { silent: true }, mutationFn: () => api.patch(rule.locked ? `/rules/${rule.id}/unlock` : `/rules/${rule.id}/lock`), onSuccess: () => { qc.invalidateQueries({ queryKey: ['rule', rule.id] }); } });
  // a rule that answers callers cannot be deleted: the page says which product or release holds it
  const erase = useMutation({ meta: { silent: true }, mutationFn: () => api.del<any>(`/rules/${rule.id}`), onSuccess: (r: any) => {
    qc.invalidateQueries({ queryKey: ['rules'] }); const ref = r?.deletedItem; const here = window.location.href;
    toastChanged(`Deleted rule ${rule.name}`, undefined, ref ? async () => { await api.post('/tenant/deleted/restore', { ref }); window.location.href = here; } : undefined);
    window.history.length > 1 ? window.history.back() : (window.location.href = browserPath('/'));
  } });
  const refused = erase.error ? `${rule.name} was not deleted: ${String((erase.error as any).message)}` : lock.error ? String((lock.error as any).message) : null;
  const a = 'text-[#0f62fe] hover:underline'; const submits = maySubmit && !pending && !['published', 'archived'].includes(st);   // an approved rule without a draft has nothing to submit
  // a rule of a product is sent with the product, after its changes are looked at; any other goes on its own,
  // as does a scorecard sent by people who cannot open its product
  const inProduct = !!rule.topicId && mayOpen;
  const send = inProduct
    ? submits && <Link href={`/p/${projectId}/topics/${rule.topicId}?step=approval`} className="h-9 rounded px-3.5 inline-flex items-center text-[13px] whitespace-nowrap bg-[#0f62fe] text-white hover:bg-[#0353e9] hover:text-white hover:no-underline">Review and send</Link>
    : (submits || pending) && <GoLive submitLabel={/SCORECARD|MODEL/.test(String(rule.type).toUpperCase()) ? 'Send for validation' : 'Send for approval'} targetType="rule" targetId={rule.id} reviewState={rule.reviewState} onPublish={() => publish.mutate()} publishing={publish.isPending} disabled={rule.locked} invalidate={[['rule', rule.id]]} />;
  // first test, then send: sending is the filled button once the cases pass, or where the product's cases do not judge the rule
  const sendFirst = submits && tab !== 'test' && (tab === 'versions' || !rule.topicId || passes);
  return (<>
    <PageHead
      title={<span className="flex flex-wrap items-baseline gap-x-2 text-[20px] leading-7 break-words">
        {rule.topicId ? (mayOpen ? <Link href={`/p/${projectId}/topics/${rule.topicId}?step=rules`} className={a}>{rule.topicName || 'Product'}</Link> : <span className="text-[#525252]">{rule.topicName || 'Product'}</span>) : <Link href={`/p/${projectId}/rules`} className={a}>Rules</Link>}
        <span aria-hidden className="text-[#6f6f6f]">/</span>
        <EditableName name={rule.name} canEdit={!readOnly} label="Rule name" className="text-[20px] leading-7" onSave={async n => { await rulesApi.update(rule.id, { name: n }); again(); }} />
      </span>}
      status={<><Status tone={state.words ? state.tone : head.tone}>{[state.words, state.live && head.words].filter(Boolean).join(' · ')}</Status>{note}</>}
      actions={<>{!sendFirst && send && <span className={`flex ${OUTLINED}`}>{send}</span>}{sendFirst && tab === 'definition' && <Btn kind="tertiary" onClick={() => onTab('test')}>Test</Btn>}{!rule.topicId && <TestBadge targetType="rule" targetId={rule.id} onOpen={() => onTab('test')} changedAt={rule.updatedAt} />}</>}
      more={[
        { label: 'Details', onClick: onDetails },
        { label: 'Compare versions', onClick: onCompare },
        { label: 'Discard draft', hidden: !(mayEdit && st === 'draft' && !rule.locked && !pending && approved), onClick: () => { drop.reset(); setDiscard(true); } },
        { label: rule.locked ? 'Unlock' : 'Lock', hidden: rule.locked && rule.lockedById !== (me as any)?.id ? !perms.admin : !mayEdit, onClick: () => { erase.reset(); lock.mutate(); } },
        { label: 'Delete rule', danger: true, hidden: !mayEdit || !perms.admin, disabled: erase.isPending, onClick: () => { lock.reset(); erase.mutate(); } },
      ]}
      primary={tab === 'test' ? <span ref={testSlot} className="flex" /> : sendFirst ? send : tab === 'definition' ? <Btn onClick={() => onTab('test')}>Test</Btn> : undefined}
      tabs={[{ key: 'definition', label: 'Edit' }, { key: 'test', label: 'Test' }, { key: 'versions', label: 'History' }]} tab={tab} onTab={k => onTab(k as RuleTab)} />
    {refused && <div className="mb-4" role="alert"><Notice kind="error">{refused}</Notice></div>}
    {discard && <Modal title="Discard draft" danger onClose={() => setDiscard(false)} onSubmit={() => drop.mutate()} submitLabel={drop.isPending ? 'Discarding' : 'Discard draft'} submitDisabled={drop.isPending} error={drop.error ? String((drop.error as any).message) : null}>
      <p>The changes since v{approved} are removed and {rule.name} goes back to v{approved}. Callers notice nothing.</p>
    </Modal>}
  </>);
}

// =============================================================================

function DefinitionTab({ rule, projectId, onSaved, onState }: { rule: any; projectId: string; /** after each save that reached the server */ onSaved: () => void; /** a change is saved by itself: said in the head */ onState: (s: SaveState) => void }) {
  const qc = useQueryClient(); const t = String(rule.type || '').toUpperCase();
  // the definition as the server has it: a long table sends only what differs from it
  const stored = useRef<any>(rule.definition);
  // when the rule was last saved with nothing in it that this screen does not show
  const shownAt = useRef<any>(rule.updatedAt);
  // somebody else changed the table too: other lines ('lines'), or what was changed here ('clash', which is not saved until a person decides)
  const [others, setOthers] = useState<'' | 'lines' | 'clash'>(''); const clash = useRef(false);
  const save = useMutation({
    mutationFn: async ({ whole, ...patch }: any) => {
      const def = patch.definition; const lines = def && !whole && t === 'DECISION_TABLE' ? lineSave(stored.current, def) : null;
      // not over what somebody else did, while the person has not said so
      if (def && !lines && !whole && clash.current) throw Object.assign(new Error('Somebody else changed this table'), { code: 'LINES_CHANGED' });
      const done: any = await rulesApi.update(rule.id, lines ? { ...patch, definition: undefined, definition_lines: { ...lines, from: { ...lines.from, at: shownAt.current } } } : patch);
      // the server put the lines into a table that holds more than this screen shows
      const theirs = lines && done.definition && !sameValue(done.definition, def) ? done.definition : null;
      // a step of a library item keeps the columns of the library, whatever was sent
      if (def) { stored.current = !lines && done.definition && !sameValue(done.definition, def) ? done.definition : def; if (!theirs) shownAt.current = done.updatedAt; } return { done, short: !!lines, theirs };
    },
    onSuccess: ({ done, short, theirs }, patch: any) => {
      onSaved(); onState(Object.keys(pending.current).length ? 'Saving' : 'Saved'); if (patch.definition) { clash.current = false; setOthers(theirs ? 'lines' : ''); }
      // a long table is not read again after every edit: the answer says what else an edit changes
      if (!short || done.splitApproval) { qc.invalidateQueries({ queryKey: ['rule', rule.id] }); return; }
      const { version, status, reviewState, updatedAt, libraryRef } = done; const reading = qc.isFetching({ queryKey: ['rule', rule.id] }) > 0;
      qc.setQueryData(['rule', rule.id], (was: any) => was && { ...was, version, status, reviewState, updatedAt, libraryRef, definition: theirs || patch.definition });
      // a read that began before this save would put the older table back when it ends
      if (reading) qc.invalidateQueries({ queryKey: ['rule', rule.id] });
    },
    onError: (e: any) => { onState('Not saved'); if (e?.code === 'LINES_CHANGED') { clash.current = true; setOthers('clash'); } },
  });
  const readOnly = useReadOnly();
  // every keystroke used to PUT straight away; replies could land out of order and leave an older definition saved
  const pending = useRef<any>({});
  const timer = useRef<any>(null);
  // one save at a time, in the order made: a later edit never lands before (and under) an earlier one
  const chain = useRef<Promise<any>>(Promise.resolve());
  const flush = () => { clearTimeout(timer.current); const p = pending.current; pending.current = {}; if (Object.keys(p).length) chain.current = chain.current.then(() => save.mutateAsync(p)).catch(() => {}); };
  useEffect(() => () => flush(), []);   // leaving the tab saves what is pending
  // a change that removes anything (row, column, band, condition…) says so and can be undone
  const lastDef = useRef<any>(rule.definition);
  const count = (x: any): number => Array.isArray(x) ? x.length + x.reduce((a, y) => a + count(y), 0) : x && typeof x === 'object' ? Object.values(x).reduce((a: number, y) => a + count(y), 0) : 0;
  const mut = { mutate: (patch: any) => {
    if (readOnly) return;   // nobody can be made to save what the screen does not let them change
    if (patch.definition !== undefined) {
      patch = { ...patch, definition: keepDates(patch.definition, rule.definition) };
      const prev = lastDef.current; lastDef.current = patch.definition;
      if (prev && count(patch.definition) < count(prev) && !(globalThis as any).__xrUndoShown) {
        (globalThis as any).__xrUndoShown = true; setTimeout(() => { (globalThis as any).__xrUndoShown = false; }, 50);
        toastRemoved(`Removed from ${rule.name}`, async () => { flush(); await chain.current; await save.mutateAsync({ definition: prev }); await qc.invalidateQueries({ queryKey: ['rule', rule.id] }); window.dispatchEvent(new CustomEvent('xrules:def-restored')); });
      }
    }
    onState('Saving'); Object.assign(pending.current, patch); clearTimeout(timer.current); timer.current = setTimeout(flush, 500); } };

  if (t === 'DECISION_TABLE') {
    const drop = () => { clearTimeout(timer.current); pending.current = {}; };
    // read again on a click only: it would take what is being typed, and an open dialog, with it
    const show = async (leave: boolean) => { if (leave) drop(); else flush(); await chain.current; if (!leave && clash.current) return; if (leave) onState('Saved'); forgetUndo(); await qc.invalidateQueries({ queryKey: ['rule', rule.id] }); window.dispatchEvent(new CustomEvent('xrules:def-restored')); };
    const keep = () => { drop(); const definition = lastDef.current; chain.current = chain.current.then(() => save.mutateAsync({ definition, whole: true })).catch(() => {}); };
    return <>
      {others && <div className="mb-3 sticky top-[var(--head-h,0px)] z-10 bg-bg" role="status"><Notice kind={others === 'clash' ? 'error' : 'info'}><div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <span>{others === 'clash' ? 'Somebody else changed the same part of this table. Your last change is not saved.' : 'Somebody else changed this table too.'}</span>
        <span className="flex gap-2">{others === 'clash' ? <><Btn kind="tertiary" onClick={() => show(true)}>Show their table</Btn><Btn kind="tertiary" onClick={keep}>Save my table</Btn></> : <Btn kind="tertiary" onClick={() => show(false)}>Show their changes</Btn>}</span>
      </div></Notice></div>}
      <DecisionTableView rule={rule} projectId={projectId} onChange={(def) => mut.mutate({ definition: def })} />
    </>;
  }
  if (t === 'DECISION_TREE') {
    return (
      <TreeDesigner
        definition={rule.definition}
        inputSchema={rule.inputSchema}
        outputSchema={rule.outputSchema}
        onChange={(def) => mut.mutate({ definition: def })}
      />
    );
  }
  if (t === 'FORMULA' && (Array.isArray(rule.definition?.lines) || !rule.definition?.code)) {
    return <CalcDesigner rule={rule} projectId={projectId} onChange={(def) => mut.mutate({ definition: def })} />;
  }
  if (t === 'SCRIPT' || t === 'FORMULA') {
    return (
      <ScriptingDesigner
        definition={rule.definition}
        ruleVariables={rule.ruleVariables}
        onChange={(def) => mut.mutate({ definition: def })}
        onVariablesChange={(vars) => mut.mutate({ ruleVariables: vars })}
      />
    );
  }
  if (t === 'LOOKUP') {
    return (
      <LookupDesigner
        definition={rule.definition}
        onChange={(def) => mut.mutate({ definition: def })}
      />
    );
  }
  if (t === 'AI_AGENT') {
    return (
      <AIAgentDesigner
        definition={rule.definition}
        projectId={projectId}
        inputSchema={rule.inputSchema}
        ruleVariables={rule.ruleVariables}
        onChange={(def) => mut.mutate({ definition: def })}
      />
    );
  }
  if (t === 'SCORECARD') {
    return (
      <ScorecardDesigner
        definition={rule.definition}
        onChange={(def) => mut.mutate({ definition: def })}
      />
    );
  }
  if (t === 'RULE_FLOW') {
    return (
      <RuleFlowDesigner
        definition={rule.definition}
        onChange={(def) => mut.mutate({ definition: def })}
      />
    );
  }

  if (t === 'NEXT_BEST_OFFER') return <Locked><NextBestOfferDefinition rule={rule} projectId={projectId} onSave={(d) => mut.mutate({ definition: d })} saving={save.isPending} /></Locked>;
  if (t === 'MODEL_CALL') return <Locked><ModelCallDefinition rule={rule} projectId={projectId} onSave={(d) => mut.mutate({ definition: d })} saving={save.isPending} /></Locked>;

  // Fallback raw JSON for any other type
  return <RawJsonDefinition rule={rule} onSave={(d) => mut.mutate({ definition: d })} />;
}

function NextBestOfferDefinition({ rule, projectId, onSave, saving }: { rule: any; projectId: string; onSave: (d: any) => void; saving: boolean }) {
  const [setId, setSetId] = useState<string>(rule.definition?.setId || '');
  const { data: sets = [] } = useQuery({ queryKey: ['offer-sets', projectId], queryFn: () => api.get<any[]>(`/adaptive/offer-sets?project_id=${projectId}`) });
  return (
    <div className="list-box p-4"><div className="max-w-[640px] space-y-3">
      <div className="text-[12px] text-[#525252]">Offer set</div>
      <Dropdown value={setId} placeholder="Choose an offer set" onChange={setSetId} options={(sets as any[]).map(x => ({ value: x.id, label: x.name, hint: `${x.offers} offers · top ${x.topN}` }))} />
      {setId && <Link className="text-[14px] text-[#0f62fe] hover:underline" href={`/p/${projectId}/offers?id=${setId}`}>Open the offer set</Link>}
      <div data-edit><button type="button" disabled={saving || !setId || setId === rule.definition?.setId} onClick={() => onSave({ ...(rule.definition || {}), setId })} className="h-9 rounded px-3.5 border border-[#c6c6c6] bg-white text-[#0f62fe] text-[13px] hover:bg-[#f4f4f4] disabled:opacity-40">Save</button></div>
    </div></div>
  );
}

function ModelCallDefinition({ rule, projectId, onSave, saving }: { rule: any; projectId: string; onSave: (d: any) => void; saving: boolean }) {
  const d0 = rule.definition || {};
  const [d, setD] = useState({ model: d0.model || '', version: d0.version ? String(d0.version) : '', forEach: d0.forEach || '', fields: (d0.fields || []).join(', ') });
  const { data: models = [] } = useQuery({ queryKey: ['models', projectId], queryFn: () => api.get<any[]>(`/models?project_id=${projectId}`) });
  const picked = (models as any[]).find(m => m.slug === d.model);
  const { data: versions = [] } = useQuery({ queryKey: ['model-versions', picked?.id], queryFn: () => api.get<any[]>(`/models/${picked.id}/versions`), enabled: !!picked?.id });
  const usable = (versions as any[]).filter(v => ['published', 'retired'].includes(v.status));
  const name = 'block text-[12px] text-[#525252] mb-1.5'; const [more, setMore] = useState(!!(d.forEach || d.fields));
  return (
    <div className="list-box p-4"><div className="space-y-4 max-w-[640px]">
      <div><label htmlFor="mc-model" className={name}>Model</label>
        <Dropdown id="mc-model" value={d.model} placeholder="Choose a model" onChange={v => setD({ ...d, model: v, version: '' })} options={(models as any[]).map(m => ({ value: m.slug, label: m.name }))} /></div>
      {d.model && <div><label htmlFor="mc-version" className={name}>Version</label>
        <Dropdown id="mc-version" value={d.version} onChange={v => setD({ ...d, version: v })} options={[{ value: '', label: 'The published version, also when a new one is published' }, ...usable.map(v => ({ value: String(v.version), label: `v${v.version}`, hint: v.status }))]} /></div>}
      <button type="button" aria-expanded={more} className="h-8 text-[14px] text-[#0f62fe] hover:underline" onClick={() => setMore(m => !m)}>{more ? 'Hide options' : 'More options'}</button>
      {more && <>
        <div><label htmlFor="mc-each" className={name}>Predict for each item in</label><input id="mc-each" className="input w-full font-mono" value={d.forEach} onChange={e => setD({ ...d, forEach: e.target.value })} placeholder="items" /></div>
        <div><label htmlFor="mc-fields" className={name}>Input fields, with a comma between</label><input id="mc-fields" className="input w-full font-mono" value={d.fields} onChange={e => setD({ ...d, fields: e.target.value })} placeholder="amount, qty, strategy" /></div></>}
      <div data-edit><Btn kind="tertiary" type="button" disabled={!d.model || saving}
        onClick={() => onSave({ model: d.model, ...(d.version ? { version: Number(d.version) } : {}), ...(d.forEach ? { forEach: d.forEach } : {}), ...(d.fields.trim() ? { fields: d.fields.split(',').map((x: string) => x.trim()).filter(Boolean) } : {}) })}>Save</Btn></div>
    </div></div>
  );
}

function RawJsonDefinition({ rule, onSave }: { rule: any; onSave: (d: any) => void }) {
  const readOnly = useReadOnly();
  const [val, setVal] = useState(JSON.stringify(rule.definition || {}, null, 2));
  const [error, setError] = useState<string | null>(null);
  return (
    <Panel title={`${kindName(rule.type)} · JSON`} actions={!readOnly && <Btn kind="tertiary" onClick={() => {
      try { onSave(JSON.parse(val)); setError(null); } catch (e: any) { setError(e.message); }
    }}>Save</Btn>}>
      <MonacoEditor
        height="540px"
        language="json"
        value={val}
        onChange={(v) => setVal(v || '')}
        options={{ readOnly, minimap: { enabled: false }, fontSize: 13 }}
      />
      {error && <div className="mt-3"><Notice kind="error">{error}</Notice></div>}
    </Panel>
  );
}
