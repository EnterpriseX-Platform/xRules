'use client';
// Setting up a product decision in order: Data → Reasons & outcomes → Steps → Rules → Test → Approval → Go live.
// One screen per step with only what it needs, and one "Next" button at the foot that also says what the step still misses.
import { useSentAgain } from '@/components/vocab/SentAgain';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ValueCombo } from '@/components/rule/ValueCombo';
import { api } from '@/lib/api';
import { useTerms } from '@/lib/terms';
import { kindName } from '@/lib/kinds';
import { useReasons } from '@/components/vocab/ReasonCodes';
import { RequestData } from './RequestData';
import { ImportTerms } from '@/components/vocab/ImportTerms';
import { Btn, Input, Modal } from '@/components/pipeline/ui';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { useCan } from '@/lib/perms';
import { AddStep, stageCounts, useStages } from './TopicStages';

export const JOURNEY = [
  { id: 'data', label: 'Data' },
  { id: 'reasons', label: 'Outcomes & reasons' },
  { id: 'steps', label: 'Steps' },
  { id: 'rules', label: 'Rules' },
  { id: 'cases', label: 'Test' },
  { id: 'approval', label: 'Approval' },
  { id: 'golive', label: 'Go live' },
] as const;
export type JourneyStep = typeof JOURNEY[number]['id'];

export interface JourneyStage { done: boolean; missing: string[]; waitingOn: string }
export interface Journey {
  steps: Record<JourneyStep, JourneyStage>;
  state: { key: 'draft' | 'testing' | 'review' | 'approved' | 'released' | 'live'; label: string; environment: string | null; /** callers get some version of it */ live?: boolean; liveIn: string | null; waitingOn: string | null };
  /** what callers get: the release that is live, or each version as soon as it is approved */ served?: { by: 'approval' | 'release'; release: { id: string; name: string } | null; environment: string | null };
  items?: { id: string; kind: string; name: string; approved: number | null; live: number | null }[];
  notReleased: { id: string; kind: string; name: string; version: number }[]; release: { id: string; name: string; createdAt: string; /** where this kind of release is opened */ href?: string } | null;
  environments: { name: string; approval: boolean; release: { id: string; name: string } | null; since: string | null; holds: boolean; current: boolean }[]; promotionPath: boolean;
  next: { kind: string; label: string; href: string | null; allowed: boolean; waitingOn: string; /** nothing waits for it */ optional?: boolean } | null; may: { edit: boolean; submit: boolean; release: boolean }; approvers: string;
}
/** What is done, what is missing and who it waits for, from the data to live. Asked again when anything on the page changes. */
export function useJourney(topicId: string, changes = '') {
  return useQuery({ queryKey: ['journey', topicId, changes], queryFn: () => api.get<Journey>(`/platform/journey/${topicId}`), enabled: !!topicId, placeholderData: (p: Journey | undefined) => p, retry: false }).data;
}

/** What each step has, from what the page already holds: marks the bar until the journey arrives. */
export function journeyDone(t: any, words: number, reasons: number, cases: number): Record<JourneyStep, boolean> {
  const ds: any[] = t.decisions || [];
  return {
    data: words > 0, reasons: reasons > 0, steps: t.shape !== 'steps' || (t.stages || []).length > 0,
    // rules are done only when every step has a rule (or is marked Not used), not when any rule exists
    rules: ds.length > 0 && (t.shape !== 'steps' || (t.stages || []).every((st: any) => (st.items || []).length > 0 || st.notUsed)), cases: cases > 0,
    approval: ds.length > 0 && ds.every(d => d.status === 'published' || d.reviewState === 'PENDING'),
    golive: false,
  };
}

/** The guided steps of a new product, inside the page head. Plain numbered text: current step bold, done steps marked. */
export function StepBar({ current, done, onPick }: { current: JourneyStep; done: Record<JourneyStep, boolean>; onPick: (s: JourneyStep) => void }) {
  return (
    <nav aria-label="Steps" className="flex flex-wrap items-center gap-x-1 gap-y-1 text-[14px] border-b border-[#e0e0e0] pb-1">
      {JOURNEY.map((s, i) => (
        <span key={s.id} className="inline-flex items-center">
          {i > 0 && <span className="px-2 text-[#c6c6c6]" aria-hidden>›</span>}
          <button type="button" aria-current={current === s.id ? 'step' : undefined} onClick={() => onPick(s.id)}
            className={`h-8 px-1 hover:underline ${current === s.id ? 'font-semibold text-[#161616] underline underline-offset-[6px] decoration-2' : 'text-[#0f62fe]'}`}>
            {i + 1} {s.label}{done[s.id] && current !== s.id ? <span className="text-[#198038]"> ✓</span> : null}
          </button>
        </span>
      ))}
    </nav>
  );
}

/** What a step still misses and who it waits for; the Go live step says all of this itself. */
export function StepMissing({ step, stage, className = '' }: { step: string; stage?: JourneyStage; className?: string }) {
  const missing = step === 'golive' ? [] : stage?.missing || [];
  if (!missing.length) return null;
  return (
    <div className={`text-[14px] text-[#525252] ${className}`} data-testid="step-missing">
      {missing.map(m => <div key={m}>{m}</div>)}
      {stage && stage.waitingOn !== 'you' && <div>Waiting on <b className="font-semibold text-[#161616]">{stage.waitingOn}</b></div>}
    </div>
  );
}

/** Next is never blocked: what the step still misses is said beside it. Only while a new product has no rules. */
export function NextBar({ step, onPick, stage }: { step: JourneyStep; onPick: (s: JourneyStep) => void; stage?: JourneyStage }) {
  const i = JOURNEY.findIndex(s => s.id === step); const next = JOURNEY[i + 1]; const prev = JOURNEY[i - 1];
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 mt-6 pt-4 border-t border-[#e0e0e0]">
      {prev && <button type="button" className="h-10 px-4 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => onPick(prev.id)}>Back: {prev.label}</button>}
      <div className="flex-1 min-w-[200px]"><StepMissing step={step} stage={stage} /></div>
      {next && <button type="button" data-kind="primary" className="h-10 pl-4 pr-8 text-[14px] bg-[#0f62fe] text-white hover:bg-[#0353e9]" onClick={() => onPick(next.id)}>Next: {next.label}</button>}
    </div>
  );
}

/** The links of every rule in the topic (what it uses, what uses it). */
export function useTopicLinks(topic: any) {
  const ds: any[] = topic?.decisions || [];
  return useQuery({ queryKey: ['topic-links', topic?.id, ds.map(d => d.id).join()], enabled: !!topic,
    queryFn: async () => { const m: Record<string, any> = {}; await Promise.all(ds.map(async d => { m[d.id] = await api.get<any>(`/platform/links/${d.kind === 'flow' ? 'flow' : 'rule'}/${d.id}`).catch(() => null); })); return m; } });
}

/** Data the topic reads, i.e. not worked out by one of its own rules. */
export function topicWords(topic: any, links: Record<string, any> | undefined) {
  const ds: any[] = topic?.decisions || [];
  const made = new Set<string>(ds.flatMap(d => [...(d.definition?.outputs || []).map((x: any) => x?.name), ...(d.type === 'FORMULA' ? (d.definition?.lines || []).map((x: any) => x?.name) : [])]).filter(Boolean));
  const w = new Map<string, { id: string; name: string; requested: boolean; dataset: boolean; by: string[] }>();
  for (const d of ds) for (const u of links?.[d.id]?.uses || []) {
    if ((u.kind !== 'word' && u.kind !== 'data') || made.has(u.id)) continue;
    const x = w.get(u.id) || { id: u.id, name: u.name, requested: u.note === 'requested', dataset: u.kind === 'data', by: [] as string[] };
    if (!x.by.includes(d.name)) x.by.push(d.name); w.set(u.id, x);
  }
  return Array.from(w.values()).sort((a, b) => a.name.localeCompare(b.name));
}

const H = ({ children, right }: { children: React.ReactNode; right?: React.ReactNode }) => <div className="flex items-center gap-4 mb-2"><h2 className="m-0 flex-1 text-[16px] text-[#161616]">{children}</h2>{right}</div>;
const PAGE = 25;

const TYPES = [{ value: 'text', label: 'Text' }, { value: 'number', label: 'Number' }, { value: 'money', label: 'Money' }, { value: 'date', label: 'Date' }, { value: 'boolean', label: 'Yes / no' }];
/** Adding data where it is missing: one word, or the fields of a sample file. */
function AddData({ projectId, known }: { projectId: string; known: any[] }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState<'' | 'word' | 'sample'>('');
  const [f, setF] = useState({ term: '', path: '', type: 'number' }); const again = useSentAgain(projectId); const sent = () => ({ term: f.term.trim(), path: f.path.trim(), type: f.type });
  const save = useMutation({ meta: { silent: true }, mutationFn: () => api.post('/platform/vocabulary', { projectId, ...sent() }),
    onSuccess: () => { ['vocab', 'vocab-sug', 'journey'].forEach(k => qc.invalidateQueries({ queryKey: [k] })); setOpen(''); } });
  // the path follows the name until it is typed over
  const path = (n: string) => n.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
  const start = () => { save.reset(); setF({ term: '', path: '', type: 'number' }); setOpen('word'); };
  return (
    <>
      <Btn kind="tertiary" onClick={start}>Add data</Btn>
      <Btn kind="tertiary" onClick={() => setOpen('sample')}>Import from a sample</Btn>
      {open === 'sample' && <ImportTerms projectId={projectId} known={known} onClose={() => { setOpen(''); qc.invalidateQueries({ queryKey: ['journey'] }); }} />}
      {open === 'word' && <Modal title="Add data" onClose={() => setOpen('')} onSubmit={() => again.ask({ words: [sent()] }, () => save.mutate(), 'Add anyway')} submitLabel="Add" submitDisabled={!f.term.trim() || !f.path.trim() || save.isPending || again.busy} error={save.error ? String((save.error as any).message) : null}>
        <Input id="dt-term" label="Name" value={f.term} onChange={(v: string) => setF(x => ({ ...x, term: v, path: !x.path || x.path === path(x.term) ? path(v) : x.path }))} placeholder="Monthly income" />
        <Input id="dt-path" label="Data path" mono value={f.path} onChange={(v: string) => setF({ ...f, path: v })} placeholder="customer.income" />
        <div><div className="text-[12px] text-[#525252] mb-1.5">Type</div><Dropdown value={f.type} onChange={v => setF({ ...f, type: v })} options={TYPES} /></div>
      </Modal>}{again.dialog}
    </>
  );
}

/** 1 · The data the decision reads, and asking IT for data that is missing. */
export function DataStep({ projectId, topic, canWrite }: { projectId: string; topic: any; canWrite: boolean }) {
  const can = useCan({ projectId }); const mayAdd = can('data');
  const { data: links } = useTopicLinks(topic);
  const { terms, label } = useTerms(projectId);
  const words = useMemo(() => topicWords(topic, links), [topic, links]);
  const [q, setQ] = useState(''); const [page, setPage] = useState(0);
  const shown = words.filter(w => !q.trim() || w.name.toLowerCase().includes(q.trim().toLowerCase()));
  const term = (name: string) => terms.find(t => t.term === name || t.path === name);
  return (
    <section>
      <H right={<span className="flex items-center gap-2">{canWrite && <RequestData projectId={projectId} topicId={topic.id} className="h-10 px-4 text-[14px]" />}{mayAdd && words.length > 0 && <AddData projectId={projectId} known={terms as any[]} />}</span>}>Data the rules read · {words.length}</H>
      <div className="bg-white border border-[#e0e0e0]">
        <div className="px-4 py-2 border-b border-[#e0e0e0]"><input aria-label="Find data" placeholder="Find data" value={q} onChange={e => { setQ(e.target.value); setPage(0); }}
          className="h-10 w-full max-w-[360px] bg-[#f4f4f4] border-b border-[#8d8d8d] px-3 text-[14px] outline-none focus:outline focus:outline-2 focus:outline-[#0f62fe] focus:-outline-offset-2" /></div>
        <table className="w-full text-[14px]">
          <thead><tr className="bg-[#e0e0e0]"><th className="text-left font-semibold px-4 h-10">Data</th><th className="text-left font-semibold px-4 h-10 w-[140px]">Type</th><th className="text-left font-semibold px-4 h-10">Read by rules</th></tr></thead>
          <tbody>{shown.slice(page * PAGE, page * PAGE + PAGE).map(w => { const t = term(w.name); return (
            <tr key={w.id} className="border-b border-[#e0e0e0]">
              <td className="px-4 py-2" title={t?.path}>{t ? label(t.path) : label(w.name)}{w.requested && <span className="text-[13px] text-[#6f6f6f]"> · asked from IT</span>}</td>
              <td className="px-4 py-2 text-[#525252]">{w.dataset ? 'Data set' : t?.type === 'number' ? 'Number' : t?.values?.length ? 'List of values' : t?.type ? t.type[0].toUpperCase() + t.type.slice(1) : '—'}</td>
              <td className="px-4 py-2 text-[#525252]">{w.by.join(', ')}</td>
            </tr>); })}</tbody>
        </table>
        {links && !words.length && <div className="px-4 py-4 text-[14px] text-[#525252]">
          <div>{terms.length ? `No rule reads any data yet. ${terms.length} ${terms.length === 1 ? 'field is' : 'fields are'} ready to use.` : 'No data in this project yet'}</div>
          {mayAdd && <div className="mt-3 flex flex-wrap gap-2"><AddData projectId={projectId} known={terms as any[]} />
            {!terms.length && <Link href="/projects/templates" className="h-10 px-4 inline-flex items-center text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8] hover:no-underline">Start from a template</Link>}</div>}
        </div>}
        {shown.length > PAGE && <div className="flex items-center gap-2 px-4 h-10 text-[13px] text-[#525252]"><span className="flex-1">{page * PAGE + 1}–{Math.min(shown.length, page * PAGE + PAGE)} of {shown.length}</span>
          <button type="button" disabled={!page} className="h-8 px-2 text-[#0f62fe] disabled:text-[#c6c6c6]" onClick={() => setPage(p => p - 1)}>Previous</button>
          <button type="button" disabled={(page + 1) * PAGE >= shown.length} className="h-8 px-2 text-[#0f62fe] disabled:text-[#c6c6c6]" onClick={() => setPage(p => p + 1)}>Next page</button></div>}
      </div>
      <div className="mt-2 text-[14px]"><Link href={`/p/${projectId}/vocabulary`}>All data</Link></div>
    </section>
  );
}

/** 2 · The outcomes the product gives (one set: sent as, which reasons lead to it, order) and the reasons. */
export function ReasonsStep({ projectId, topic, settings, canWrite }: { projectId: string; topic: any; settings: React.ReactNode; canWrite?: boolean }) {
  const { data: reasons = [] } = useReasons(projectId);
  const [all, setAll] = useState(false); const mayReasons = useCan({ projectId })('data');
  const raised = useMemo(() => {
    const s = new Set<string>(); const txt = JSON.stringify((topic.decisions || []).map((d: any) => d.definition || {}));
    (reasons as any[]).forEach(r => { if (r.code && txt.includes(`"${r.code}"`)) s.add(r.code); }); return s;
  }, [topic, reasons]);
  const list = (reasons as any[]).filter(r => !r._removed).sort((a, b) => (a.priority ?? 1e9) - (b.priority ?? 1e9));
  const shown = all ? list : list.slice(0, 10);
  return (
    <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_340px]">
      <div className="min-w-0 space-y-8">
        <OutcomesTable topic={topic} reasons={list} canWrite={!!canWrite} />
        <section className="min-w-0">
          <H right={<Link href={`/p/${projectId}/vocabulary/reasons`} className="text-[14px]">{mayReasons ? 'Edit reasons' : 'All reasons'}</Link>}>Reasons · {list.length}</H>
          <div className="bg-white border border-[#e0e0e0]">
            <table className="w-full text-[14px]">
              <thead><tr className="bg-[#e0e0e0]"><th className="text-left font-semibold px-4 h-10 w-[90px]">Reason</th><th className="text-left font-semibold px-4 h-10">Text</th><th className="text-left font-semibold px-4 h-10 w-[110px]">Outcome</th><th className="text-left font-semibold px-4 h-10 w-[150px]">In this product</th></tr></thead>
              <tbody>{shown.map(r => (
                <tr key={r.id || r.code} className="border-b border-[#e0e0e0]">
                  <td className="px-4 py-2 tabular-nums">{r.code}</td><td className="px-4 py-2">{r.text}</td><td className="px-4 py-2">{r.outcome}</td>
                  <td className="px-4 py-2 text-[#525252]">{raised.has(r.code) ? 'Given by a rule' : '—'}</td>
                </tr>))}</tbody>
            </table>
            {!list.length && <div className="px-4 py-4 text-[14px] text-[#6f6f6f]">No reasons yet. <Link href={`/p/${projectId}/vocabulary/reasons`} className="text-[#0f62fe]">Add reasons</Link></div>}
            {list.length > 10 && <button type="button" className="w-full text-left px-4 h-10 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => setAll(a => !a)}>{all ? 'Show first 10' : `Show all ${list.length}`}</button>}
          </div>
        </section>
      </div>
      <aside className="min-w-0"><H>When no reason is given</H>{settings}</aside>
    </div>
  );
}

type ORow = { name: string; sentAs: string | null; priority: number; _removed?: boolean };
const OUTCOME_NAMES = ['Approve', 'Refer', 'Decline', 'Reject', 'Cancel', 'Pending'];
/** One outcome set per product: Outcome · Sent as (the code other systems receive) · Reasons that lead to it · Order. */
export function OutcomesTable({ topic, reasons, canWrite }: { topic: any; reasons: any[]; canWrite: boolean }) {
  const qc = useQueryClient();
  const base: ORow[] = useMemo(() => [...(topic.outcomes || [])].sort((a: any, b: any) => a.priority - b.priority), [topic.outcomes]);
  const [rows, setRows] = useState<ORow[] | null>(null);
  const cur = rows || base;
  const dirty = !!rows || !topic.outcomesSaved;
  const save = useMutation({ meta: { failLabel: "Couldn't save the outcomes" },
    mutationFn: () => api.post(`/platform/topics/${topic.id}/update`, { settings: { outcomes: cur.filter(r => !r._removed && r.name.trim()).map((r, i) => ({ name: r.name.trim(), sentAs: r.sentAs?.trim() || null, priority: i + 1 })) } }),
    onSuccess: () => { setRows(null); qc.invalidateQueries({ queryKey: ['topic', topic.id] }); } });
  const set = (i: number, p: Partial<ORow>) => setRows(cur.map((r, k) => (k === i ? { ...r, ...p } : r)));
  const move = (i: number, d: -1 | 1) => { const n = [...cur]; const j = i + d; if (j < 0 || j >= n.length) return; [n[i], n[j]] = [n[j], n[i]]; setRows(n); };
  const leadsTo = (o: string) => reasons.filter(r => String(r.outcome).toLowerCase() === o.toLowerCase());
  const cell = 'h-10 w-full bg-[#f4f4f4] border-b border-[#8d8d8d] px-3 text-[14px] outline-none focus:outline focus:outline-2 focus:outline-[#0f62fe] focus:-outline-offset-2';
  return (
    <section className="min-w-0">
      <H>Outcomes · {cur.filter(r => !r._removed).length}</H>
      <div className="bg-white border border-[#e0e0e0]">
        <table className="w-full text-[14px]">
          <thead><tr className="bg-[#e0e0e0]"><th className="text-left font-semibold px-4 h-10 w-[64px]">Order</th><th className="text-left font-semibold px-4 h-10 w-[170px]">Outcome</th><th className="text-left font-semibold px-4 h-10 w-[190px]">Sent as</th><th className="text-left font-semibold px-4 h-10">Reasons that lead to it</th>{canWrite && <th className="w-[150px]" />}</tr></thead>
          <tbody>{cur.map((r, i) => { const rs = leadsTo(r.name); const own = rs.filter(x => x.result && x.result !== (r.sentAs || r.name));
            return (
              <tr key={i} className={`border-b border-[#e0e0e0] align-top ${r._removed ? 'text-[#8d8d8d] [&>td:not(:last-child)]:line-through' : ''}`}>
                <td className="px-4 py-2 tabular-nums">{i + 1}</td>
                <td className="px-4 py-1">{canWrite && !r._removed ? <ValueCombo className={cell} value={r.name} values={OUTCOME_NAMES} ariaLabel={`Outcome ${i + 1}`} onChange={v => set(i, { name: v })} /> : <div className="py-1">{r.name}</div>}</td>
                <td className="px-4 py-1">{canWrite && !r._removed ? <ValueCombo className={cell} value={r.sentAs || ''} placeholder={r.name} values={OUTCOME_NAMES} ariaLabel={`${r.name} sent as`} onChange={v => set(i, { sentAs: v || null })} /> : <div className="py-1">{r.sentAs || r.name}</div>}</td>
                <td className="px-4 py-2">{rs.length ? <span title={rs.map(x => x.code).join(', ')}>{rs.length > 8 ? `${rs.slice(0, 8).map(x => x.code).join(', ')} and ${rs.length - 8} more` : rs.map(x => x.code).join(', ')}</span> : String(topic.settings?.noReason?.outcome || 'Approve').toLowerCase() === r.name.toLowerCase() ? 'When no reason is given' : '—'}
                  {own.length > 0 && <div className="text-[13px] text-[#525252]">{own.map(x => `${x.code} sent as ${x.result}`).join(' · ')}</div>}</td>
                {canWrite && <td className="px-2 py-1 whitespace-nowrap text-right">{r._removed
                  ? <button type="button" className="h-8 px-3 text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => set(i, { _removed: false })}>Undo</button>
                  : <><button type="button" aria-label={`Move ${r.name} up`} disabled={!i} className="h-8 w-8 text-[#525252] hover:bg-[#e8e8e8] disabled:text-[#c6c6c6]" onClick={() => move(i, -1)}>↑</button>
                    <button type="button" aria-label={`Move ${r.name} down`} disabled={i === cur.length - 1} className="h-8 w-8 text-[#525252] hover:bg-[#e8e8e8] disabled:text-[#c6c6c6]" onClick={() => move(i, 1)}>↓</button>
                    <button type="button" className="h-8 px-3 text-[#da1e28] hover:bg-[#fff1f1]" onClick={() => set(i, { _removed: true })}>Remove</button></>}</td>}
              </tr>); })}</tbody>
        </table>
        {canWrite && <div className="flex items-center gap-2 px-4 py-2">
          <button type="button" className="h-8 text-[14px] text-[#0f62fe] hover:underline" onClick={() => setRows([...cur, { name: '', sentAs: null, priority: cur.length + 1 }])}>Add outcome</button>
          <span className="flex-1" />
          {dirty && <button type="button" disabled={save.isPending} className="h-10 pl-4 pr-8 text-[14px] bg-[#0f62fe] text-white hover:bg-[#0353e9] disabled:opacity-40" onClick={() => save.mutate()}>{save.isPending ? 'Saving' : 'Save outcomes'}</button>}
          {rows && <button type="button" className="h-10 px-4 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => setRows(null)}>Cancel</button>}
        </div>}
      </div>
    </section>
  );
}

/** 3 · The ordered steps (Policy, Income, …) and, for a new product, what product and date they run for. */
export function StepsStep({ topic, canWrite, settings, onOpenRules }: { topic: any; canWrite: boolean; settings?: React.ReactNode; onOpenRules: () => void }) {
  const s = useStages(topic); const ds: any[] = topic.decisions || [];
  const [ren, setRen] = useState<{ id: string; name: string } | null>(null);
  return (
    <div className={settings ? 'grid gap-8 lg:grid-cols-[minmax(0,1fr)_340px]' : 'max-w-[720px]'}>
      <section className="min-w-0">
        <H>Steps · {s.stages.length}</H>
        {topic.shape !== 'steps' ? <div className="bg-white border border-[#e0e0e0] px-4 py-4 text-[14px] text-[#525252]">Rules are grouped by question (who qualifies, how much, which one)</div> : (
          <div className="bg-white border border-[#e0e0e0]">
            {s.stages.map((st, i) => (
              <div key={st.id} className="flex items-center gap-x-4 px-4 min-h-12 border-b border-[#e0e0e0]">
                <span className="w-6 text-[#525252] tabular-nums">{i + 1}</span>
                {ren?.id === st.id
                  ? <form className="flex-1 flex items-center gap-2 py-1" onSubmit={e => { e.preventDefault(); if (ren.name.trim()) s.rename(st.id, ren.name.trim()); setRen(null); }}>
                      <input autoFocus aria-label="Step name" value={ren.name} onChange={e => setRen({ id: st.id, name: e.target.value })} onKeyDown={e => { if (e.key === 'Escape') setRen(null); }}
                        className="h-10 flex-1 bg-[#f4f4f4] border-b border-[#8d8d8d] px-3 text-[14px] outline-none focus:outline focus:outline-2 focus:outline-[#0f62fe]" />
                      <button type="submit" className="h-10 px-4 text-[14px] bg-[#0f62fe] text-white">Save</button></form>
                  : <button type="button" className="flex-1 min-w-0 text-left text-[15px] text-[#161616] hover:underline" disabled={!canWrite} onClick={() => setRen({ id: st.id, name: st.name })}>{st.name}</button>}
                <span className="text-[13px] text-[#525252] whitespace-nowrap">{stageCounts(st, ds)}</span>
                {canWrite && <span className="inline-flex">
                  <button type="button" aria-label={`Move ${st.name} up`} disabled={i === 0} className="h-8 w-8 text-[#525252] hover:bg-[#e8e8e8] disabled:text-[#c6c6c6]" onClick={() => s.move(i, -1)}>↑</button>
                  <button type="button" aria-label={`Move ${st.name} down`} disabled={i === s.stages.length - 1} className="h-8 w-8 text-[#525252] hover:bg-[#e8e8e8] disabled:text-[#c6c6c6]" onClick={() => s.move(i, 1)}>↓</button></span>}
              </div>
            ))}
            {!s.stages.length && <div className="px-4 py-4 text-[14px] text-[#6f6f6f]">No steps yet</div>}
            {canWrite && <div className="px-4 py-3"><AddStep topic={topic} /></div>}
          </div>
        )}
        {ds.length > 0 && <button type="button" className="mt-2 h-8 text-[14px] text-[#0f62fe] hover:underline" onClick={onOpenRules}>Rules in each step</button>}
      </section>
      {settings && <aside className="min-w-0"><H>Product</H>{settings}</aside>}
    </div>
  );
}

/** Approval is only offered once the cases pass; until then the step says what fails. */
export function caseSummary(cases: any[]) {
  const list = cases.filter(c => !c._removed);
  const run = list.filter(c => c.lastStatus && c.lastStatus !== 'PENDING');
  return { total: list.length, run: run.length, pass: list.filter(c => c.lastStatus === 'PASS').length, fail: list.filter(c => c.lastStatus === 'FAIL' || c.lastStatus === 'ERROR').length };
}

/** The product's own cases and those of its rules and flows, counted as the list of products and a release count them. */
export function allCases(own: { total: number; run: number; pass: number }, items: { tests?: { total: number; pass: number; run?: number } }[]) {
  return items.reduce((a, d) => ({ total: a.total + (d.tests?.total || 0), run: a.run + (d.tests?.run || 0), pass: a.pass + (d.tests?.pass || 0) }), { total: own.total, run: own.run, pass: own.pass });
}

export const ruleKind = (d: any) => kindName(d.type);
