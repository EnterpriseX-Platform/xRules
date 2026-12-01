'use client';
import { useParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { PageHead, Table, Td, Tag, pct } from '@/components/pipeline/ui';

export default function DecisionsPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const { data: d } = useQuery({ queryKey: ['mon-dec', projectId], queryFn: () => api.get<any>(`/platform/monitor/decisions?project_id=${projectId}&hours=168`) });
  if (!d) return <div className="page-pad" />;
  const max = Math.max(1, ...d.byRule.map((r: any) => r.n));
  return (
    <div className="page-pad">
      <PageHead title="How decisions are going" sub={`7 days · checked ${d.totals.total.toLocaleString()} requests · failed ${d.totals.failed.toLocaleString()} (${pct(d.totals.failed, d.totals.total)}%)`} />
      <h2 className="text-[20px] mb-3">Most frequent reason codes</h2>
      <Table head={['Reason code', 'Level', 'Count', 'Share']} empty={!d.byRule.length ? <div className="px-4 py-6 text-[14px] text-[#525252]">No reason codes reported in these 7 days</div> : undefined}>
        {d.byRule.map((r: any) => <tr key={r.code + r.severity}><Td>{r.code}</Td><Td><Tag tone={r.severity === 'ERROR' ? 'red' : r.severity === 'WARNING' ? 'orange' : 'gray'}>{r.severity[0] + String(r.severity).slice(1).toLowerCase()}</Tag></Td><Td>{r.n.toLocaleString()}</Td><Td><div className="w-64 h-2 bg-[#e0e0e0]"><div className="h-2 bg-[#0f62fe]" style={{ width: `${(r.n / max) * 100}%` }} /></div></Td></tr>)}
      </Table>
      <h2 className="text-[20px] mt-8 mb-3">By product</h2>
      <Table head={['Product', 'Decisions', 'Failed', 'Average time']}>
        {(d.byProduct || []).map((a: any) => <tr key={a.product || '-'}><Td>{a.product || 'Not tied to a product'}</Td><Td>{a.n.toLocaleString()}</Td><Td>{a.failed} ({pct(a.failed, a.n)}%)</Td><Td>{a.avg_ms ?? '—'} ms</Td></tr>)}
      </Table>
    </div>
  );
}
