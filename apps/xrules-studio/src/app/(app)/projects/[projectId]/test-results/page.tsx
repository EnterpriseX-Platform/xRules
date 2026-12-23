'use client';
// Which rules and products fail now: the latest run of each (or every run), failing first. Beside the list, the names of
// the failing cases of the chosen one, those broken since the run before on top; a name opens that case in its Test tab.
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { seesAny, useCan, usePerms } from '@/lib/perms';
import { useAddress } from '@/lib/address';
import { casesHref, failingWithoutRun, fieldsOff, openRun, runBefore, runsShown, sinceBefore, sinceText, targetKey, type CaseResult, type CaseRun } from '@/lib/test-runs';
import { GroupedList } from '@/components/ui/GroupedList';
import { PassCount, WorkArea } from '@/components/ui/frame';
import { Btn, Notice, PageHead, fmtTime } from '@/components/pipeline/ui';

export default function TestResultsPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const perms = usePerms(); const can = useCan({ projectId });
  // whoever may change the rule or product is sent to fix its cases
  const mayFix = (r: CaseRun) => r.canView !== false && (r.targetType === 'topic' ? can('products', 'edit', { projectId: r.projectId, topicId: r.targetId })
    : can(r.topicId ? 'products' : 'shared_rules', 'edit', { projectId: r.projectId, topicId: r.topicId, ruleId: r.targetId }));
  const at = useAddress();
  const { data: caseRuns = [], isFetched, error, refetch } = useQuery({ queryKey: ['case-runs', projectId], queryFn: () => api.get<CaseRun[]>(`/platform/test-runs?kind=topic&project_id=${projectId}`), refetchInterval: 10000 });
  const oneProject = !projectId.startsWith('_');
  const { data: topics = [] } = useQuery({ queryKey: ['topics', projectId], queryFn: () => api.get<any[]>(`/platform/topics?project_id=${projectId}`), enabled: oneProject && seesAny(perms, ['products']) });
  const all = [...failingWithoutRun(topics as any[], caseRuns as CaseRun[]), ...(caseRuns as CaseRun[])];
  // two products may have the same name: the line under it says what each is sold as
  const soldAs = new Map((topics as any[]).map(t => [t.id, t.product as string | null]));
  const kind = at.get('kind'); const every = at.get('every') === '1';
  const list = runsShown(all, kind, every);
  const sel = openRun(list, at.get('open'));

  return (
    <div className="page-pad">
      <PageHead title="Test results" more={oneProject ? [{ label: 'Ready to go live?', href: `/p/${projectId}/go-live` }] : undefined} actions={
          <button type="button" role="switch" aria-checked={every} onClick={() => at.set({ every: every ? null : '1', open: null })} className="h-9 px-3 flex items-center gap-2 text-[13px] hover:bg-[#e8e8e8] whitespace-nowrap">
            Every run<span aria-hidden className={`w-8 h-4 rounded-full relative ${every ? 'bg-[#0f62fe]' : 'bg-[#8d8d8d]'}`}><span className={`absolute top-0.5 h-3 w-3 rounded-full bg-white ${every ? 'left-[18px]' : 'left-0.5'}`} /></span>
          </button>
        }
        tabs={[{ key: '', label: 'Rules and products' }, { key: 'topic', label: 'Products' }, { key: 'rule', label: 'Rules' }]} tab={kind} onTab={k => at.set({ kind: k, open: null })} />
      {error && !all.length ? <><Notice kind="error">{String((error as any).message || error)}</Notice><Btn kind="tertiary" className="mt-4" onClick={() => refetch()}>Try again</Btn></> : (
      <WorkArea width={360} asideTitle={sel?.name} asideKey={sel ? (every ? sel.id : targetKey(sel)) : undefined} onClose={() => at.set({ open: 'none' })}
        aside={sel && <RunDetail r={sel} before={runBefore(all, sel)} projectId={projectId} />}>
        <GroupedList listKey="tests" groupDefault="status" closedGroups={['Passing']} isLoading={!isFetched} activeId={sel?.id}
          rows={list.map(r => ({ ...r, product: r.targetType === 'topic' ? r.name : null, status: r.failed ? 'Failing' : 'Passing', updatedAt: r.createdAt, tags: [r.targetType === 'rule' ? 'Rule' : 'Product'] }))}
          emptyText={kind || every ? 'No runs match' : 'No runs yet'}
          emptyCta={!kind && oneProject && seesAny(perms, ['products']) ? <Link href={`/p/${projectId}/topics`} className="h-9 rounded px-3.5 inline-flex items-center text-[13px] border border-[#c6c6c6] bg-white text-[#0f62fe] hover:bg-[#f4f4f4] hover:no-underline">Open products</Link> : undefined}
          onRowClick={(r: any) => at.set({ open: every ? r.id : targetKey(r) })}
          columns={[
            // the name opens the cases themselves; a press elsewhere in the row shows them beside the list
            { header: 'Rule or product', minWidth: 200, value: (r: any) => r.name, cell: (r: any) => <div className="whitespace-normal break-words py-2">{r.canView === false ? <span>{r.name}</span> : <Link href={casesHref(r, projectId)} onClick={e => e.stopPropagation()} className="text-[#0f62fe] hover:underline">{r.name}</Link>}<span className="block text-[13px] text-[#525252]">{[r.targetType === 'rule' ? 'Rule' : 'Product', soldAs.get(r.targetId)].filter(Boolean).join(' · ')}</span></div> },
            { header: 'Cases', minWidth: 210, priority: 1, cell: (r: any) => <PassCount pass={r.passed} total={r.total} /> },
            { header: 'To do', width: '110px', priority: 2, cell: (r: any) => (r.failed && mayFix(r) ? <Link href={casesHref(r, projectId)} onClick={e => e.stopPropagation()} aria-label={`Fix cases of ${r.name}`} className="text-[13px] text-[#0f62fe] hover:underline">Fix cases</Link> : null) },
            { header: 'Since the run before', minWidth: 170, priority: 3, cell: (r: any) => { const b = runBefore(all, r); const s = r.createdAt ? sinceText(sinceBefore(r, b), b) : 'Not run together yet'; return <span title={s}>{s}</span>; } },
            { header: 'When', minWidth: 170, priority: 4, cell: (r: any) => fmtTime(r.createdAt) },
          ]} />
      </WorkArea>)}
    </div>
  );
}

function Cases({ title, cases, r, projectId }: { title: string; cases: CaseResult[]; r: CaseRun; projectId: string }) {
  if (!cases.length) return null;
  return (
    <section>
      <h3 className="m-0 mb-1 text-[14px] font-semibold text-[#161616]">{title} <span className="font-normal text-[#525252] tabular-nums">{cases.length}</span></h3>
      <ul className="m-0 p-0 list-none border-t border-[#e0e0e0]">{cases.map(c => { const says = <>
          <span className={`block text-[14px] break-words ${r.canView === false ? 'text-[#161616]' : 'text-[#0f62fe]'}`}>{c.name}</span>
          {(c.checks || []).slice(0, 2).map((m, i) => <span key={i} className="block text-[13px] text-[#525252] break-words">{m}</span>)}
          {(c.checks || []).length > 2 && <span className="block text-[13px] text-[#525252]">and {(c.checks || []).length - 2} more</span>}
        </>;
        return <li key={c.id} className="border-b border-[#e0e0e0]">{r.canView === false ? <div className="py-2">{says}</div>
          : <Link prefetch={false} href={casesHref(r, projectId, c.id)} className="block py-2 hover:bg-[#e8e8e8] hover:no-underline">{says}</Link>}</li>; })}</ul>
    </section>
  );
}

function RunDetail({ r, before, projectId }: { r: CaseRun; before?: CaseRun; projectId: string }) {
  const s = sinceBefore(r, before);
  const off = fieldsOff(r.fields); const fields = Object.keys(r.fields || {}).length;
  const list = (title: string, cases: CaseResult[]) => <Cases title={title} cases={cases} r={r} projectId={projectId} />;
  return (
    <div className="space-y-5 text-[14px] text-[#161616]">
      <div className="text-[13px] text-[#525252]">{r.createdAt && `Run ${fmtTime(r.createdAt)} · `}<span className="tabular-nums">{r.passed} of {r.total}</span> cases pass</div>
      {s ? <>{list('Broken since the run before', s.broken)}{list('Failing, not in the run before', s.fresh)}{list('Still failing', s.still)}</>
        : r.results ? list('Failing cases', r.results.filter(c => !c.pass))
        : r.failed > 0 && <div>{r.createdAt ? 'This run kept the counts only.' : 'These cases were run one by one.'} {r.canView !== false && <Link href={casesHref(r, projectId)} className="text-[#0f62fe] hover:underline">Open its failing cases</Link>}</div>}
      {s && s.fixed.length > 0 && <details><summary className="h-8 flex items-center cursor-pointer text-[#0f62fe]">Fixed since the run before, {s.fixed.length}</summary><ul className="m-0 p-0 list-none">{s.fixed.map(c => <li key={c.id} className="py-1 break-words">{c.name}</li>)}</ul></details>}
      {fields > 0 && (
        <section>
          <h3 className="m-0 mb-1 text-[14px] font-semibold">Values that match</h3>
          {off.length > 0 && <dl className="m-0 border-t border-[#e0e0e0]">{off.map(([f, [ok, n]]) => <div key={f} className="flex gap-3 py-1.5 border-b border-[#e0e0e0]"><dt className="flex-1 min-w-0 break-words">{f}</dt><dd className="m-0 tabular-nums">{ok} of {n}</dd></div>)}</dl>}
          <div className="mt-1 text-[13px] text-[#525252]">{off.length ? `${fields - off.length} of ${fields} fields match in every case` : fields === 1 ? 'The field matches in every case' : `All ${fields} fields match in every case`}</div>
        </section>)}
    </div>
  );
}
