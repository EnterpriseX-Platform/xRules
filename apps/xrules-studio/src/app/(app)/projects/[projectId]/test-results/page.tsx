'use client';
// Every run of every rule's and product's cases: when, how many pass, which values match and what changed since the run
// before, with each team's "Ready to go live?" status per product release. Each row opens that rule's or product's Test tab.
import { useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useQueries, useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { PageHead, Table, Td, fmtTime } from '@/components/pipeline/ui';
import { Dropdown } from '@/components/pipeline/Dropdown';

type CaseRun = { id: string; targetType: 'topic' | 'rule'; targetId: string; topicId?: string; projectId?: string; name: string; createdAt: string; total: number; passed: number; failed: number; fields?: Record<string, [number, number]>; results?: { id: string; name: string; pass: boolean; checks?: string[] }[] };
const TEAM_ORDER = ['Risk Modeling', 'Model Validation', 'Credit Policy', 'Policy Approver', 'Architecture', 'Ops / Release', 'Audit / Management'];

// one short line: how many fields match in every case, then the fields that do not (worst first)
function FieldsLine({ fields }: { fields?: Record<string, [number, number]> }) {
  const all = Object.entries(fields || {});
  if (!all.length) return <>—</>;
  const off = all.filter(([, [ok, n]]) => ok < n).sort((a, b) => (a[1][0] / a[1][1]) - (b[1][0] / b[1][1]));
  return <span title={all.map(([f, [ok, n]]) => `${f} ${ok}/${n}`).join('\n')}>
    {all.length - off.length} of {all.length} fields match in every case{off.length > 0 && <span className="text-[#525252]"> · {off.slice(0, 3).map(([f, [ok, n]]) => `${f} ${ok}/${n}`).join(' · ')}{off.length > 3 ? ` · ${off.length - 3} more` : ''}</span>}
  </span>;
}

export default function TestResultsPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const [open, setOpen] = useState<string | null>(null);
  const [kind, setKind] = useState('');
  const { data: caseRuns = [], isFetched } = useQuery({ queryKey: ['case-runs', projectId], queryFn: () => api.get<CaseRun[]>(`/platform/test-runs?kind=topic&project_id=${projectId}`), refetchInterval: 10000 });
  const all = caseRuns as CaseRun[];
  const key = (r: CaseRun) => `${r.targetType}:${r.targetId}`;
  // one row per rule or product (its latest run) unless every run is asked for
  const [every, setEvery] = useState(false);
  const firstOf = new Set<string>();
  const list = all.filter(r => !kind || r.targetType === kind).filter(r => every || (!firstOf.has(key(r)) && !!firstOf.add(key(r))));
  // the run before this one of the same rule or product
  const before = (r: CaseRun) => all.slice(all.indexOf(r) + 1).find(x => key(x) === key(r));
  const changed = (r: CaseRun) => {
    const b = before(r); if (!b?.results || !r.results) return null;
    const was = new Map(b.results.map(x => [x.id, x.pass]));
    return { fixed: r.results.filter(x => x.pass && was.get(x.id) === false).length, broken: r.results.filter(x => !x.pass && was.get(x.id) === true).length };
  };
  const testTab = (r: CaseRun) => r.targetType === 'rule' ? `/p/${r.projectId || projectId}/rules/${r.targetId}/tests` : `/p/${r.projectId || projectId}/topics/${r.targetId}?step=cases`;

  return (
    <div className="page-pad">
      <PageHead title="Test results" />
      <GoLiveByTeam projectId={projectId} />
      <div className="flex items-end gap-4 mt-8 mb-3">
        <h2 className="m-0 flex-1 text-[16px] text-[#161616]">Runs</h2>
        <button type="button" role="switch" aria-checked={every} onClick={() => setEvery(v => !v)} className="h-10 px-3 flex items-center gap-2 text-[14px] hover:bg-[#e8e8e8] whitespace-nowrap">
          <span aria-hidden className={`w-8 h-4 rounded-full relative ${every ? 'bg-[#0f62fe]' : 'bg-[#8d8d8d]'}`}><span className={`absolute top-0.5 h-3 w-3 rounded-full bg-white ${every ? 'left-[18px]' : 'left-0.5'}`} /></span>Every run
        </button>
        <div className="w-[200px]"><Dropdown id="tr-kind" value={kind} onChange={setKind} options={[{ value: '', label: 'Rules and products' }, { value: 'topic', label: 'Products' }, { value: 'rule', label: 'Rules' }]} /></div>
      </div>
      <Table head={['Rule or product', 'Cases', 'Values that match', 'Since the run before', 'When']} empty={isFetched && !list.length ? <div className="px-4 py-6 text-[14px] text-[#525252]">No runs yet</div> : null}>
        {list.flatMap(r => { const c = changed(r); const fails = (r.results || []).filter(x => !x.pass); return [
          <tr key={r.id} className="hover:bg-[#e8e8e8] cursor-pointer" onClick={() => setOpen(open === r.id ? null : r.id)}>
            <Td><Link href={testTab(r)} onClick={e => e.stopPropagation()} className="text-[#0f62fe] hover:underline">{r.name}</Link><span className="ml-2 text-[13px] text-[#6f6f6f]">{r.targetType === 'rule' ? 'Rule' : 'Product'}</span></Td>
            <Td><span className={`st ${r.failed ? 'st-fail' : 'st-pass'}`} data-status={r.failed ? 'fail' : 'pass'}><span aria-hidden className="st-mark" />{r.passed} of {r.total} pass</span></Td>
            <Td className="!whitespace-normal"><FieldsLine fields={r.fields} /></Td>
            <Td>{c ? `${c.fixed} fixed · ${c.broken} broken` : 'First run'}</Td>
            <Td>{fmtTime(r.createdAt)}</Td>
          </tr>,
          open === r.id ? <tr key={r.id + '-d'}><td colSpan={5} className="bg-[#f4f4f4] px-6 py-3 text-[13px]">
            {fails.length ? fails.map(x => <div key={x.id} className="py-1">{r.targetType === 'topic'
              ? <Link href={`/p/${r.projectId || projectId}/why?topic=${r.targetId}&case=${x.id}`} className="font-semibold text-[#0f62fe] hover:underline">{x.name}</Link>
              : <span className="font-semibold">{x.name}</span>} <span className="text-[#525252]">{(x.checks || []).join(' · ')}</span></div>) : <div>Every case passed</div>}
          </td></tr> : null,
        ]; })}
      </Table>
    </div>
  );
}

/** Per product release, each team's checks from "Ready to go live?": passing, failing, or not checked yet. */
function GoLiveByTeam({ projectId }: { projectId: string }) {
  const { data: topics = [] } = useQuery({ queryKey: ['topics', projectId], queryFn: () => api.get<any[]>(`/platform/topics?project_id=${projectId}`), enabled: !projectId.startsWith('_') });
  const products = Array.from(new Set((topics as any[]).map(t => t.product).filter(Boolean))) as string[];
  const gates = useQueries({ queries: products.map(p => ({ queryKey: ['gate', projectId, p], queryFn: () => api.get<any>(`/platform/gate?project_id=${projectId}&product=${encodeURIComponent(p)}`).catch(() => null), staleTime: 30_000 })) });
  if (!products.length) return null;
  const rows = products.map((p, i) => ({ p, g: gates[i]?.data }));
  const teams = TEAM_ORDER.filter(t => rows.some(r => (r.g?.results || []).some((x: any) => x.team === t)));
  const cell = (g: any, team: string) => {
    const xs = (g?.results || []).filter((x: any) => x.team === team);
    if (!xs.length) return <span className="text-[#8d8d8d]">—</span>;
    if (!g.lastRun) return <span className="text-[#525252]">Not checked</span>;
    const bad = xs.filter((x: any) => !x.ok && x.blocking).length; const ok = xs.filter((x: any) => x.ok).length;
    return <span className={bad ? 'text-[#da1e28]' : 'text-[#198038]'}>{bad ? `${bad} blocking` : `${ok} of ${xs.length}`}</span>;
  };
  return (
    <div>
      <h2 className="m-0 mb-3 text-[16px] text-[#161616]">Ready to go live?</h2>
      <div className="bg-white border border-[#e0e0e0] overflow-x-auto">
        <table className="w-full text-[14px] border-collapse min-w-[720px]">
          <thead><tr className="bg-[#e0e0e0] text-left">
            <th className="h-10 px-4 font-semibold text-[12px]">Product release</th>
            <th className="h-10 px-4 font-semibold text-[12px]">Status</th>
            {teams.map(t => <th key={t} className="h-10 px-4 font-semibold text-[12px] whitespace-nowrap">{t}</th>)}
          </tr></thead>
          <tbody>{rows.map(({ p, g }) => (
            <tr key={p} className="border-t border-[#e0e0e0]">
              <td className="h-11 px-4"><Link href={`/p/${projectId}/go-live?product=${encodeURIComponent(p)}`} className="text-[#0f62fe] hover:underline">{p}</Link></td>
              <td className={`px-4 ${!g?.lastRun ? 'text-[#525252]' : g.ready && !g.stale ? 'text-[#198038]' : 'text-[#da1e28]'}`}>{!g ? '—' : !g.lastRun ? 'Not checked yet' : g.ready ? (g.stale ? 'Changed since checked' : 'Ready') : 'Not ready'}</td>
              {teams.map(t => <td key={t} className="px-4 whitespace-nowrap tabular-nums">{cell(g, t)}</td>)}
            </tr>))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
