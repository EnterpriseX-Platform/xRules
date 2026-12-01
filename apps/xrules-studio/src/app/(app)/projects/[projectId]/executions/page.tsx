'use client';
import { useQuery } from '@tanstack/react-query';
import { Activity } from 'lucide-react';
import { PageContent, PageHeader } from '@/components/layout/AppShell';
import { EntityTable, StatusPill } from '@/components/EntityList';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { executionsApi, api } from '@/lib/api';
import { Table, Td, Tag, fmtTime } from '@/components/pipeline/ui';

export default function ExecutionsPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const { data: rows = [], isLoading } = useQuery({
    queryKey: ['executions', projectId],
    queryFn: () => executionsApi.list({ limit: 100, project_id: projectId }),
  });

  const { data: flowRuns = [] } = useQuery({ queryKey: ['flow-executions', projectId], queryFn: () => api.get<any[]>(`/data/flow-executions?project_id=${projectId}`) });

  return (
    <PageContent>
      <PageHeader
        title="Executions"
        description="Live log of every rule and flow execution"
        stats={[{ label: 'Recent', value: rows.length }]}
      />
      {flowRuns.length > 0 && (
        <div className="mb-8">
          <h2 className="text-[20px] mb-3">Decision flow results</h2>
          <Table head={['Flow', 'Result', 'When', 'Duration']}>
            {flowRuns.map((r: any) => (
              <tr key={r.id} className="hover:bg-[#e8e8e8]">
                <Td><Link className="text-[#0f62fe] hover:underline" href={`/p/${projectId}/executions/${r.id}`}>{r.flow}</Link> <span className="text-[13px] text-[#525252]">v{r.version}</span></Td>
                <Td><span className="flex gap-1">{r.summary?.error ? <Tag tone="red">ERROR {r.summary.error}</Tag> : <Tag tone="green">Passed</Tag>}{r.summary?.warning ? <Tag tone="orange">WARNING {r.summary.warning}</Tag> : null}{r.summary?.skipped ? <Tag>SKIPPED {r.summary.skipped}</Tag> : null}</span></Td>
                <Td>{fmtTime(r.at)}</Td>
                <Td mono>{r.ms} ms</Td>
              </tr>
            ))}
          </Table>
        </div>
      )}
      <EntityTable
        rows={rows}
        isLoading={isLoading}
        emptyText="No executions yet"
        emptyIcon={Activity}
        columns={[
          { header: 'Rule', cell: (r: any) => (
              <div>
                <div className="text-sm font-medium">{r.ruleName || r.rule?.name || 'unnamed'}</div>
                
              </div>
            ),
          },
          { header: 'Status', cell: (r: any) => <StatusPill status={r.status} /> },
          { header: 'Duration', cell: (r: any) => <span className="tabular-nums">{r.duration ?? '—'} ms</span>, align: 'right' },
          { header: 'When', cell: (r: any) => <span className="text-[#525252]">{fmtTime(r.createdAt)}</span>, align: 'right' },
        ]}
      />
    </PageContent>
  );
}
