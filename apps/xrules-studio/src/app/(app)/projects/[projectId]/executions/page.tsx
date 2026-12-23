'use client';
import { GroupedList, useServerTableQuery } from '@/components/ui/GroupedList';
import { useQuery } from '@tanstack/react-query';
import { PageContent, PageHeader } from '@/components/layout/AppShell';
import { StatusPill } from '@/components/EntityList';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { executionsApi, api } from '@/lib/api';
import { Table, Td, Tag, fmtTime } from '@/components/pipeline/ui';

export default function ExecutionsPage() {
  // server paging: search, filters, sort and page go to the server (millions of rows)
  const tq = useServerTableQuery('executions');
  const { projectId: pid } = useParams<{ projectId: string }>();
  const { data: page } = useQuery({ queryKey: ['executions', pid, tq], queryFn: () => api.get<{ rows: any[]; total: number }>(`/executions?with_total=1&project_id=${pid}&page=${tq.page}&limit=${tq.size}&q=${encodeURIComponent(tq.q)}&sort=${encodeURIComponent(tq.sort)}&dir=${tq.dir}&f=${encodeURIComponent(tq.f)}`), placeholderData: (p: any) => p });

  const { projectId } = useParams<{ projectId: string }>();
  const { data: flowRuns = [] } = useQuery({ queryKey: ['flow-executions', projectId], queryFn: () => api.get<any[]>(`/data/flow-executions?project_id=${projectId}`) });

  return (
    <PageContent>
      <PageHeader
        title="All calls"

        stats={page ? [{ label: 'Executions', value: page.total.toLocaleString() }] : undefined}
      />
      {flowRuns.length > 0 && (
        <div className="mb-8">
          <h2 className="text-[16px] text-[#161616] mb-2">Decision flow results</h2>
          <Table head={['Flow', 'Result', 'When', { label: 'Duration', right: true }]}>
            {flowRuns.map((r: any) => (
              <tr key={r.id} className="hover:bg-[#e8e8e8]">
                <Td><Link className="text-[#0f62fe] hover:underline" href={`/p/${projectId}/executions/${r.id}`}>{r.flow}</Link> <span className="text-[13px] text-[#525252]">v{r.version}</span></Td>
                <Td><span className="flex gap-1">{r.status === 'FAILED' ? <Tag tone="red">Failed</Tag> : r.summary?.error ? <Tag tone="red">ERROR {r.summary.error}</Tag> : <Tag tone="green">Passed</Tag>}{r.summary?.warning ? <Tag tone="orange">WARNING {r.summary.warning}</Tag> : null}{r.summary?.skipped ? <Tag>SKIPPED {r.summary.skipped}</Tag> : null}</span></Td>
                <Td>{fmtTime(r.at)}</Td>
                <Td className="text-right">{r.ms} ms</Td>
              </tr>
            ))}
          </Table>
        </div>
      )}
      <GroupedList listKey="executions" groupDefault="none" server={{ total: page?.total ?? 0 }} isLoading={!page}
        rows={(page?.rows || []).map((r: any) => ({ ...r, name: r.ruleName || r.rule?.name || r.flow?.name || 'unnamed', updatedAt: r.createdAt, status: r.status }))}
        emptyText="No executions yet"
        hrefFor={(r: any) => `/p/${projectId}/executions/${r.id}`}
        columns={[
          { header: 'What ran', cell: (r: any) => r.name, value: (r: any) => r.name },
          { header: 'From', cell: (r: any) => r.source, value: (r: any) => r.source },
          { header: 'Status', cell: (r: any) => <StatusPill status={r.status} />, value: (r: any) => String(r.status || '').toUpperCase() },
          { header: 'Duration', cell: (r: any) => <span className="tabular-nums">{r.duration ?? '—'} ms</span>, align: 'right', value: (r: any) => r.duration, type: 'number' },
          { header: 'When', cell: (r: any) => <span className="text-[#525252]">{fmtTime(r.createdAt)}</span>, align: 'right', value: (r: any) => r.createdAt, type: 'date' },
        ]} />
    </PageContent>
  );
}
