'use client';
import { useParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { PageHead, Table, Td, Tag, pct } from '@/components/pipeline/ui';

export default function DecisionsPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const { data: d } = useQuery({ queryKey: ['mon-dec', projectId], queryFn: () => api.get<any>(`/platform/monitor/decisions?project_id=${projectId}&hours=168`) });
  if (!d) return <div className="px-8 py-6" />;
  const max = Math.max(1, ...d.byRule.map((r: any) => r.n));
  return (
    <div className="px-8 py-6">
      <PageHead title="How decisions are going" sub={`7 days · checked ${d.totals.total.toLocaleString()} requests · failed ${d.totals.failed.toLocaleString()} (${pct(d.totals.failed, d.totals.total)}%)`} />
      <h2 className="text-[20px] mb-3">Most frequent rules</h2>
      <Table head={['Rule code', 'Level', 'Count', '']}>
        {d.byRule.map((r: any) => <tr key={r.code + r.severity}><Td mono>{r.code}</Td><Td><Tag tone={r.severity === 'ERROR' ? 'red' : r.severity === 'WARNING' ? 'orange' : 'gray'}>{r.severity}</Tag></Td><Td mono>{r.n.toLocaleString()}</Td><Td><div className="w-64 h-2 bg-[#e0e0e0]"><div className="h-2 bg-[#0f62fe]" style={{ width: `${(r.n / max) * 100}%` }} /></div></Td></tr>)}
      </Table>
      <h2 className="text-[20px] mt-8 mb-3">By product</h2>
      <Table head={['Product', 'Decisions', 'Failed', 'Average time']}>
        {(d.byProduct || []).map((a: any) => <tr key={a.product || '-'}><Td>{a.product || 'Not tied to a product'}</Td><Td mono>{a.n.toLocaleString()}</Td><Td mono>{a.failed} ({pct(a.failed, a.n)}%)</Td><Td mono>{a.avg_ms ?? '—'} ms</Td></tr>)}
      </Table>
    </div>
  );
}
