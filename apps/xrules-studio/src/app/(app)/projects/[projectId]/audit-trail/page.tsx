'use client';
import { GroupedList, useListParams, distinctFrom } from '@/components/ui/GroupedList';
import Link from 'next/link';
// Audit trail: who did what in this project (edits, submissions, approvals, releases, promotions, live parameters,
// rollbacks, member changes). Read-only for everyone who can see the project.
import { Fragment, useState } from 'react';
import { useParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { PageContent, PageHeader } from '@/components/layout/AppShell';
import { WorkArea } from '@/components/ui/frame';
import { fmtTime } from '@/components/pipeline/ui';
import { auditLabel as label } from '@/lib/audit-labels';
import { detail } from './detail';

/** The reason given: approval note, fix-session reason, change note. */
function why(a: any): string { const d = a.details || {}; return d.note || d.decisionNote || d.reason || d.comment || d.message || ''; }
/** Where the entry points: the decision trace when there is one, else the changed item. */
function itemHref(a: any, projectId: string): string | null {
  const d = a.details || {};
  if (d.executionId) return `/executions/${d.executionId}`;
  const type = String(a.resource || d.targetType || '').toLowerCase(); const id = a.resourceId || d.targetId;
  if (!id) return null;
  const pid = a.projectId || projectId;
  if (type === 'rule') return `/p/${pid}/rules/${id}`;
  if (type === 'product' && d.product) return `/p/${pid}/go-live?product=${encodeURIComponent(d.product)}`;   // the go-live checks name a product, not a topic
  if (type === 'topic' || type === 'product') return `/p/${pid}/topics/${id}`;
  if (type.includes('flow')) return `/p/${pid}/flows/${id}`;
  if (type === 'api_spec') return `/apis/${id}`;
  return null;
}

const AUDIT_COLS = [
  { header: 'When', serverKey: 'createdAt', type: 'date' as const },
  { header: 'Who' },
  { header: 'What', serverKey: 'action' },
  { header: 'Detail' }, { header: 'Why' }, { header: 'Item' },
];
export default function AuditTrailPage() {
  const { projectId } = useParams<{ projectId: string }>();
  // server-side: search, filters, sort and cursor pages run on the server (the audit grows without end)
  const params = useListParams('audit', AUDIT_COLS);
  const [noise, setNoise] = useState(false);
  const [sel, setSel] = useState<any>(null);
  const { data: pg, isError } = useQuery({ meta: { page: true }, queryKey: ['audit-trail', projectId, params], queryFn: () => api.get<any>(`/platform/audit?project_id=${projectId}&${params}`), placeholderData: (p: any) => p });
  const isNoise = (a: any) => /^auth\./.test(String(a.action)) || /login|sign_?in|logout/.test(String(a.action));
  const items = ((pg?.items || []) as any[]).filter(a => noise || !isNoise(a));
  return (
    <PageContent>
      <PageHeader title="Audit trail" more={[{ label: noise ? 'Hide sign-ins' : 'Show sign-ins', onClick: () => setNoise(v => !v) }]} />
      <WorkArea width={400} asideTitle={sel ? label(sel.action) : undefined} asideKey={sel?.id} onClose={() => setSel(null)} aside={sel && <div className="text-[14px]">
        <div className="text-[13px] text-[#525252] mb-3">{fmtTime(sel.at)} · {sel.by || '—'}</div>
        {why(sel) && <div className="mb-3"><div className="text-[12px] text-[#525252]">Why</div>{why(sel)}</div>}
        {/* what changed: before → after when the entry carries it, else every recorded field */}
        <div className="text-[12px] text-[#525252] mb-1">What changed</div>
        <dl className="m-0 grid grid-cols-[120px_minmax(0,1fr)] gap-x-3 gap-y-1 text-[13px]">{Object.entries(sel.details || {}).filter(([k]) => !['projectId', 'actAs', 'highlight'].includes(k)).map(([k, v]: [string, any]) => (
          <Fragment key={k}><dt className="text-[#525252] break-words">{k}</dt><dd className="m-0 break-words">{v && typeof v === 'object' && ('from' in v || 'to' in v) ? `${JSON.stringify(v.from ?? '—')} → ${JSON.stringify(v.to ?? '—')}` : typeof v === 'object' ? JSON.stringify(v) : String(v)}</dd></Fragment>))}</dl>
        {itemHref(sel, projectId) && <Link className="inline-block mt-4 text-[#0f62fe] hover:underline" href={itemHref(sel, projectId)!}>Open the item</Link>}
      </div>}>
      <GroupedList listKey={'audit' as any} groupDefault="none" server={{ total: pg?.total ?? 0, nextCursor: pg?.nextCursor ?? null, distinct: distinctFrom(`/platform/audit?project_id=${projectId}&${params}`) }} isLoading={!pg && !isError}
        rows={items.map(a => ({ ...a, name: label(a.action), owner: a.by, updatedAt: a.at, status: null }))}
        emptyText={isError ? 'The audit trail could not be read' : 'No entries'}
        onRowClick={(a: any) => setSel(a)} activeId={sel?.id}
        columns={[
          { header: 'When', width: '170px', serverKey: 'createdAt', type: 'date', value: (a: any) => a.at, cell: (a: any) => fmtTime(a.at) },
          { header: 'Who', width: '200px', cell: (a: any) => <>{a.by ? <span title={a.by}>{a.by}</span> : '—'}{a.details?.actAs && <span className="block truncate text-[12px] text-[#525252]" title={a.details.actAs.by}>acting, signed in as {a.details.actAs.by}</span>}</> },
          { header: 'What', serverKey: 'action', value: (a: any) => a.action, cell: (a: any) => label(a.action) },
          { header: 'Detail', cell: (a: any) => <span className="text-[#525252]" title={detail(a)}>{detail(a)}</span> },
          { header: 'Why', cell: (a: any) => <span className="text-[#525252]" title={why(a)}>{why(a)}</span> },
          { header: 'Item', width: '120px', cell: (a: any) => itemHref(a, projectId) ? <Link prefetch={false} href={itemHref(a, projectId)!} className="text-[#0f62fe] hover:underline">{a.details?.executionId ? 'Decision trace' : 'Open'}</Link> : '' },
        ]} />
      </WorkArea>
    </PageContent>
  );
}
