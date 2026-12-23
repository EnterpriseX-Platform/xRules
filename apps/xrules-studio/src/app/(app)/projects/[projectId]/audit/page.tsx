'use client';
// Executions across projects: every decision of the organization, newest first (/bi/audit/v2, cursor pages).
import { useState } from 'react';
import { useParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '@/lib/store';
import { api } from '@/lib/api';
import { pageBase } from '@/lib/project-switch';
import { SearchBox, fmtTime } from '@/components/pipeline/ui';
import { OrgTabs } from '@/components/layout/OrgTabs';
import { PageContent, PageHeader } from '@/components/layout/AppShell';
import { EntityTable, StatusPill } from '@/components/EntityList';
import { callName, callOutcome } from '../executions/call';

const PAGE = 50;
/** What decided: the product when it is known, else the flow or the rule. */
const nameOf = (r: any): { name: string; via: string } => {
  const ran = r.flow?.name || r.rule?.name || r.ruleId || 'Deleted';
  return r.product?.name ? { name: r.product.name, via: ran === 'Deleted' ? '' : ran } : callName({ ...r, ruleName: ran });
};

export default function AuditPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const ws = useAuth(s => s.workspace);
  const [search, setSearch] = useState('');
  const [cursor, setCursor] = useState<string | undefined>(undefined);

  const { data, isLoading, isError } = useQuery({
    queryKey: ['audit', ws?.id, cursor],
    queryFn: () => api.get<any[]>(`/bi/audit/v2?workspaceId=${ws?.id}${cursor ? `&after=${cursor}` : ''}&page_size=${PAGE}`),
    enabled: !!ws?.id,
  });

  // Backend wraps as { success, data, nextCursor }; api.ts unwraps once → we
  // get the array directly. Fall back to .data for older shape.
  const rawRows: any[] = Array.isArray(data) ? data : ((data as any)?.data || []);
  const nextCursor: string | undefined = rawRows.length === PAGE ? rawRows[PAGE - 1].id : undefined;   // a full page: there may be older ones
  const q = search.trim().toLowerCase();
  const rows: any[] = rawRows.filter((r: any) => { const n = nameOf(r); return !q || `${n.name} ${n.via} ${r.id || ''} ${r.apiKeyId || ''}`.toLowerCase().includes(q); });

  const orgLevel = projectId.startsWith('_');
  return (
    <PageContent>
      <OrgTabs off={!orgLevel}>
      {!orgLevel && <PageHeader title="Executions across projects" more={[{ label: 'Tools', href: `/p/${projectId}/tools` }]} />}

      <SearchBox label="Search the rows below by name or id" placeholder="Search the rows below" value={search} onChange={setSearch} className="mb-4" />

      <EntityTable
        rows={rows}
        isLoading={isLoading}
        emptyText={isError ? 'The executions could not be loaded' : q ? 'No row below matches' : 'No executions yet'}
        hrefFor={(r: any) => `${pageBase(projectId)}/executions/${r.id}`}
        columns={[
          { header: 'What ran', cell: (r: any) => { const n = nameOf(r); const small = [n.via, r.ruleVersion != null ? `v${r.ruleVersion}` : ''].filter(Boolean).join(' · '); return (
            <div className="py-1 break-words">{n.name}{small && <div className="text-[12px] leading-4 text-[#6f6f6f]">{small}</div>}</div>); } },
          { header: 'Outcome', cell: (r: any) => callOutcome(r) || '—' },
          { header: 'Status', cell: (r: any) => <StatusPill status={r.status} /> },
          { header: 'From', cell: (r: any) => <div>{r.source}{r.apiKeyId && <div className="text-[12px] leading-4 text-[#6f6f6f]" title={r.apiKeyId}>key <span className="font-mono">{r.apiKeyId.slice(0, 8)}…</span></div>}</div> },
          { header: 'Duration', cell: (r: any) => <span className="tabular-nums whitespace-nowrap">{r.duration == null ? '—' : `${r.duration} ms`}</span>, align: 'right' },
          { header: 'When', cell: (r: any) => <span className="text-[#525252] whitespace-nowrap">{fmtTime(r.createdAt)}</span>, align: 'right' },
        ]}
      />
      {(cursor || nextCursor) && <div className="flex justify-end gap-2 pt-4">
        {cursor && <button type="button" className="pg-btn" onClick={() => setCursor(undefined)}>Newest</button>}
        {nextCursor && <button type="button" className="pg-btn" onClick={() => setCursor(nextCursor)}>Load older</button>}
      </div>}
      </OrgTabs>
    </PageContent>
  );
}
