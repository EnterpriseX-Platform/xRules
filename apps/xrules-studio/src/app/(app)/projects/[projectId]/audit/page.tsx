'use client';
import { fmtTime } from '@/components/pipeline/ui';
import { OrgTabs } from '@/components/layout/OrgTabs';
import { useParams as useOrgParams } from 'next/navigation';
// Audit log viewer — backed by /bi/audit/v2 endpoint (cursor pagination + filters).
import Link from 'next/link';
import { useState } from 'react';
import { useParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { ListTree, Search, Wrench } from 'lucide-react';
import { useAuth } from '@/lib/store';
import { api } from '@/lib/api';
import { PageContent, PageHeader } from '@/components/layout/AppShell';
import { EntityTable, StatusPill, Pill } from '@/components/EntityList';

const PAGE = 50;
/** What decided: the product when it is known, else the flow or the rule. */
const nameOf = (r: any): string => r.product?.name || r.flow?.name || r.rule?.name || r.ruleId || 'Deleted';

export default function AuditPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const ws = useAuth(s => s.workspace);
  const [search, setSearch] = useState('');
  const [cursor, setCursor] = useState<string | undefined>(undefined);

  const { data, isLoading } = useQuery({
    queryKey: ['audit', ws?.id, cursor],
    queryFn: () => api.get<any[]>(`/bi/audit/v2?workspaceId=${ws?.id}${cursor ? `&after=${cursor}` : ''}&page_size=${PAGE}`),
    enabled: !!ws?.id,
  });

  // Backend wraps as { success, data, nextCursor }; api.ts unwraps once → we
  // get the array directly. Fall back to .data for older shape.
  const rawRows: any[] = Array.isArray(data) ? data : ((data as any)?.data || []);
  const nextCursor: string | undefined = rawRows.length === PAGE ? rawRows[PAGE - 1].id : undefined;   // a full page: there may be older ones
  const rows: any[] = rawRows.filter((r: any) =>
    !search ||
    nameOf(r).toLowerCase().includes(search.toLowerCase()) ||
    (r.id || '').includes(search),
  );

  const orgLevel = String(useOrgParams<any>()?.projectId || '').startsWith('_');
  return (
    <PageContent>
      <OrgTabs off={!orgLevel}>
      {!orgLevel && <PageHeader
        title="Audit Log"
        description="Every rule execution recorded with input, output, duration, correlation ID, and API key."
        stats={[{ label: 'Rows', value: rows.length }]}
        actions={
          <Link href={`/p/${projectId}/tools`} className="btn-ghost" title="Project utilities — DRD JSON, schema bundles, debug helpers">
            <Wrench className="h-3.5 w-3.5" />
            Tools
          </Link>
        }
      />}

      <div className="flex items-center gap-3 mb-4">
        <div className="flex-1 relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-subtle" />
          <input className="input w-full pl-9" placeholder="Search by name or id" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        {cursor && <button className="btn-outline text-xs" onClick={() => setCursor(undefined)}>Newest</button>}
        {nextCursor && <button className="btn-outline text-xs" onClick={() => setCursor(nextCursor)}>Load older</button>}
      </div>

      <EntityTable
        rows={rows}
        isLoading={isLoading}
        emptyText="No audit entries"
        emptyIcon={ListTree}
        columns={[
          { header: 'Decided by', cell: (r: any) => (
            <div>
              <div className="text-sm font-medium">{nameOf(r)}</div>
              {r.ruleVersion != null && <div className="text-[13px] text-[#525252]">v{r.ruleVersion}</div>}
            </div>
          ) },
          { header: 'From', cell: (r: any) => r.source },
          { header: 'Status', cell: (r: any) => <StatusPill status={r.status} /> },
          { header: 'Duration', cell: (r: any) => <span className="tabular-nums">{r.duration ?? '—'} ms</span>, align: 'right' },
          { header: 'API Key', cell: (r: any) => <span className="font-mono text-[11px] text-subtle">{r.apiKeyId ? r.apiKeyId.slice(0, 8) + '…' : '—'}</span> },
          { header: 'When', cell: (r: any) => <span className="text-[#525252]">{fmtTime(r.createdAt)}</span>, align: 'right' },
        ]}
      />
      </OrgTabs>
    </PageContent>
  );
}
