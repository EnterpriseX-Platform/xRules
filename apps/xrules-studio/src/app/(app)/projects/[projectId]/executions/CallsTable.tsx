'use client';
import { GroupedList, useServerTableQuery } from '@/components/ui/GroupedList';
import { useQuery } from '@tanstack/react-query';
import { StatusPill } from '@/components/EntityList';
import { useParams } from 'next/navigation';
import { api } from '@/lib/api';
import { pageBase } from '@/lib/project-switch';
import { fmtTime } from '@/components/pipeline/ui';
import { callName, callOutcome } from './call';

/** Every call, newest first: of the project, or of every project the person may see (project name _all). */
export function CallsTable() {
  // server paging: search, filters, sort and page go to the server (millions of rows)
  const tq = useServerTableQuery('executions');
  const { projectId } = useParams<{ projectId: string }>();
  const { data: page, isError } = useQuery({ queryKey: ['executions', projectId, tq], queryFn: () => api.get<{ rows: any[]; total: number }>(`/executions?with_total=1&project_id=${projectId}&page=${tq.page}&limit=${tq.size}&q=${encodeURIComponent(tq.q)}&sort=${encodeURIComponent(tq.sort)}&dir=${tq.dir}&f=${encodeURIComponent(tq.f)}`), placeholderData: (p: any) => p });

  // the server filters and sorts by these column names
  return (
    <GroupedList listKey="executions" groupDefault="none" server={{ total: page?.total ?? 0 }} isLoading={!page && !isError}
      rows={(page?.rows || []).map((r: any) => ({ ...r, ...callName(r), updatedAt: r.createdAt }))}
      emptyText={isError ? 'The calls could not be loaded' : 'No calls yet'}
      hrefFor={(r: any) => `${pageBase(projectId)}/executions/${r.id}`}
      columns={[
        { header: 'What ran', cell: (r: any) => <span className="whitespace-normal break-words">{r.name}{r.via && <span className="ml-2 text-[13px] text-[#6f6f6f]">{r.via}</span>}</span>, value: (r: any) => r.name, minWidth: 220 },
        { header: 'Outcome', cell: (r: any) => { const o = callOutcome(r); return <span title={o || undefined}>{o || '—'}</span>; }, minWidth: 180, priority: 1 },
        { header: 'From', cell: (r: any) => <div className="text-[#525252]">{r.source}{r.apiKeyId && <div className="text-[12px] leading-4 text-[#6f6f6f]" title={r.apiKeyId}>key <span className="font-mono">{r.apiKeyId.slice(0, 8)}…</span></div>}</div>, value: (r: any) => r.source, minWidth: 130, priority: 4 },
        { header: 'Status', cell: (r: any) => <StatusPill status={r.status} />, value: (r: any) => String(r.status || '').toUpperCase(), minWidth: 110, priority: 5 },
        { header: 'Duration', cell: (r: any) => <span className="tabular-nums">{r.duration == null ? '—' : `${r.duration} ms`}</span>, align: 'right', value: (r: any) => r.duration, type: 'number', minWidth: 110, priority: 3 },
        { header: 'When', cell: (r: any) => <span className="text-[#525252]">{fmtTime(r.createdAt)}</span>, align: 'right', value: (r: any) => r.createdAt, type: 'date', minWidth: 170, priority: 2 },
      ]} />
  );
}
