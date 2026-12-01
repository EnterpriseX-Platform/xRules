'use client';
// Every run of a product's cases (and of test suites, for developers): when, how many pass, which values match,
// and what changed since the run before.
import { useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { PageHead, Table, Td, Tag, fmtTime } from '@/components/pipeline/ui';
import { useDevMode } from '@/lib/devmode';

type CaseRun = { id: string; topicId: string; projectId?: string; topic: string; createdAt: string; total: number; passed: number; failed: number; fields?: Record<string, [number, number]>; results?: { id: string; name: string; pass: boolean; checks?: string[] }[] };

// one short line: how many fields match in every case, then the fields that do not (worst first)
function FieldsLine({ fields }: { fields?: Record<string, [number, number]> }) {
  const all = Object.entries(fields || {});
  if (!all.length) return <>—</>;
  const off = all.filter(([, [ok, n]]) => ok < n).sort((a, b) => (a[1][0] / a[1][1]) - (b[1][0] / b[1][1]));
  return <span title={all.map(([f, [ok, n]]) => `${f} ${ok}/${n}`).join('\n')}>
    {all.length - off.length} of {all.length} fields match in every case{off.length > 0 && <span className="text-[#525252]"> · {off.slice(0, 3).map(([f, [ok, n]]) => `${f} ${ok}/${n}`).join(' · ')}{off.length > 3 ? ` · ${off.length - 3} more` : ''}</span>}
  </span>;
}

export default function TestRunsPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const [dev] = useDevMode();
  const [open, setOpen] = useState<string | null>(null);
  const { data: caseRuns = [], isFetched } = useQuery({ queryKey: ['case-runs', projectId], queryFn: () => api.get<CaseRun[]>(`/platform/test-runs?kind=topic&project_id=${projectId}`), refetchInterval: 10000 });
  const { data: runs = [] } = useQuery({ queryKey: ['test-runs', projectId], queryFn: () => api.get<any[]>(`/platform/test-runs?project_id=${projectId}`), refetchInterval: 10000, enabled: dev });
  const list = caseRuns as CaseRun[];
  // the run before this one of the same product
  const before = (r: CaseRun) => list.slice(list.indexOf(r) + 1).find(x => x.topicId === r.topicId);
  const changed = (r: CaseRun) => {
    const b = before(r); if (!b?.results || !r.results) return null;
    const was = new Map(b.results.map(x => [x.id, x.pass]));
    return { fixed: r.results.filter(x => x.pass && was.get(x.id) === false).length, broken: r.results.filter(x => !x.pass && was.get(x.id) === true).length };
  };
  return (
    <div className="page-pad">
      <PageHead title="Case runs" />
      <Table head={['Product', 'Cases', 'Values that match', 'Since the run before', 'When']} empty={isFetched && !list.length ? <div className="px-4 py-6 text-[14px] text-[#525252]">No case runs yet</div> : null}>
        {list.flatMap(r => { const c = changed(r); const fails = (r.results || []).filter(x => !x.pass); return [
          <tr key={r.id} className="hover:bg-[#e8e8e8] cursor-pointer" onClick={() => setOpen(open === r.id ? null : r.id)}>
            <Td><Link href={`/p/${r.projectId || projectId}/topics/${r.topicId}?step=cases`} onClick={e => e.stopPropagation()} className="text-[#0f62fe] hover:underline">{r.topic}</Link></Td>
            <Td><span className={r.failed ? 'text-[#da1e28]' : 'text-[#198038]'}>{r.passed} of {r.total} pass</span></Td>
            <Td className="!whitespace-normal"><FieldsLine fields={r.fields} /></Td>
            <Td>{c ? `${c.fixed} fixed · ${c.broken} broken` : 'First run'}</Td>
            <Td>{fmtTime(r.createdAt)}</Td>
          </tr>,
          open === r.id ? <tr key={r.id + '-d'}><td colSpan={5} className="bg-[#f4f4f4] px-6 py-3 text-[13px]">
            {fails.length ? fails.map(x => <div key={x.id} className="py-1"><Link href={`/p/${r.projectId || projectId}/why?topic=${r.topicId}&case=${x.id}`} className="font-semibold text-[#0f62fe] hover:underline">{x.name}</Link> <span className="text-[#525252]">{(x.checks || []).join(' · ')}</span></div>) : <div>Every case passed</div>}
          </td></tr> : null,
        ]; })}
      </Table>
      {dev && <>
        <h2 className="text-[16px] mt-8 mb-2">Test suite runs</h2>
        <Table head={['Suite', 'Result', 'Passed', 'When']} empty={!(runs as any[]).length ? <div className="px-4 py-6 text-[14px] text-[#525252]">No runs yet</div> : null}>
          {(runs as any[]).flatMap(r => [
            <tr key={r.id} className="hover:bg-[#e8e8e8] cursor-pointer" onClick={() => setOpen(open === r.id ? null : r.id)}>
              <Td>{r.testSuite?.name}</Td><Td>{!r.totalRows ? <Tag tone="gray">No cases</Tag> : r.status === 'SUCCESS' ? <Tag tone="green">All passed</Tag> : r.status === 'FAILED' ? <Tag tone="red">Failed {r.failed}</Tag> : <Tag tone="blue">{r.status.toLowerCase()}</Tag>}</Td>
              <Td mono>{r.passed}/{r.totalRows}</Td><Td>{fmtTime(r.finishedAt || r.createdAt)}</Td>
            </tr>,
            open === r.id ? <tr key={r.id + '-d'}><td colSpan={4} className="bg-[#f4f4f4] px-6 py-3">{(r.coverage?.results || []).map((x: any) => <div key={x.id} className="text-[13px] py-1"><b>{x.pass ? 'Passed' : 'Failed'}</b> {x.name} {(x.checks || []).filter((c: any) => !c.ok).map((c: any) => c.message).join(' · ')}</div>)}</td></tr> : null,
          ])}
        </Table>
      </>}
    </div>
  );
}
