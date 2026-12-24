'use client';
import { GroupedList, useListParams, distinctFrom } from '@/components/ui/GroupedList';
import Link from 'next/link';
// Change history: who changed what, when and why (edits, submissions, approvals, releases, promotions, live settings,
// rollbacks, member changes). Read-only for everyone who can see the project.
import { Fragment, useMemo, useState } from 'react';
import { useParams, useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { PageContent, PageHeader } from '@/components/layout/AppShell';
import { WorkArea } from '@/components/ui/frame';
import { fmtTime } from '@/components/pipeline/ui';
import { auditLabel as label } from '@/lib/audit-labels';
import { namesOf } from '@/lib/pick';
import { detail, facts, thing } from './detail';

/** The reason given: approval note, fix-session reason, change note. */
function why(a: any): string { const d = a.details || {}; return d.note || d.decisionNote || d.reason || d.comment || d.message || (a.action === 'review.comment' && d.text) || ''; }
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
  { header: 'What changed', serverKey: 'action' },
  { header: 'Who', serverKey: 'by' },
  { header: 'When', serverKey: 'createdAt', type: 'date' as const },
  { header: 'Why' },
];
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d/;
export default function AuditTrailPage() {
  const { projectId } = useParams<{ projectId: string }>();
  // server-side: search, filters, sort and pages run on the server (the history grows without end)
  const [noise, setNoise] = useState(false);
  const query = useSearchParams(), item = query?.get('item') || '', entry = query?.get('entry');   // only the changes of one item; entry: the one that is open at first
  const params = `${useListParams('audit', AUDIT_COLS)}${noise ? '' : '&signins=0'}${item ? `&f.resourceId=${encodeURIComponent(item)}` : ''}`;
  const [chosen, setSel] = useState<any>(undefined);
  const { data: pg, isError } = useQuery({ meta: { page: true }, queryKey: ['audit-trail', projectId, params], queryFn: () => api.get<any>(`/platform/audit?project_id=${projectId}&${params}`), placeholderData: (p: any) => p });
  const items = (pg?.items || []) as any[];
  const sel = chosen === undefined ? items.find(a => a.id === entry) ?? null : chosen;
  // many entries keep only the id of what was changed; its name is the one it has now
  const { data: rules } = useQuery(namesOf('rule', projectId)); const { data: flows } = useQuery(namesOf('flow', projectId)); const { data: topics } = useQuery(namesOf('topic', projectId));
  const names = useMemo(() => new Map([...(rules || []), ...(flows || []), ...(topics || [])].map(x => [x.id, x.name])), [rules, flows, topics]);
  const said = (a: any) => { const t = thing(a, id => names.get(id)); return t ? `${label(a.action)}: ${t}` : label(a.action); };
  const actAs = (a: any): string => (a.details?.actAs ? `acting, signed in as ${a.details.actAs.by}` : '');
  const href = sel && itemHref(sel, projectId); const page = `/p/${projectId}/audit-trail`, called = item && (names.get(item) || thing(items[0] || {}) || 'one item');
  return (
    <PageContent>
      <PageHeader title={item ? `Change history of ${called}` : 'Change history'} more={[...(item ? [{ label: 'Show every item', href: page }] : []), { label: noise ? 'Hide sign-ins' : 'Show sign-ins', onClick: () => setNoise(v => !v) }]} />
      <WorkArea width={400} asideTitle={sel ? label(sel.action) : undefined} asideKey={sel?.id} onClose={() => setSel(null)} aside={sel && <div className="text-[14px] text-[#161616]">
        {thing(sel, id => names.get(id)) && <div className="break-words">{thing(sel, id => names.get(id))}</div>}
        {detail(sel) && <div className="break-words text-[#525252]">{detail(sel)}</div>}
        <div className="mt-1 text-[13px] text-[#525252]">{[sel.by || 'Not recorded', actAs(sel), fmtTime(sel.at)].filter(Boolean).join(' · ')}</div>
        {href && <Link className="inline-block mt-2 text-[#0f62fe] hover:underline" href={href}>{sel.details?.executionId ? 'Open the decision' : 'Open the item'}</Link>}
        {sel.resourceId && sel.resourceId !== projectId && sel.resourceId !== item && <Link className="block w-fit mt-2 text-[#0f62fe] hover:underline" href={`${page}?item=${encodeURIComponent(sel.resourceId)}`} onClick={() => setSel(null)}>All changes of this item</Link>}
        {why(sel) && <div className="mt-4 break-words"><div className="text-[12px] text-[#525252]">Why</div>{why(sel)}</div>}
        {facts(sel).length > 0 && <>
          <div className="mt-4 mb-1 text-[12px] text-[#525252]">Everything recorded</div>
          <dl className="m-0 grid grid-cols-[120px_minmax(0,1fr)] gap-x-3 gap-y-1 text-[13px]">{facts(sel).map((f, i) => (
            <Fragment key={i}><dt className="text-[#525252] break-words">{f.label}</dt><dd className={`m-0 break-words whitespace-pre-line ${f.id ? 'font-mono text-[12px] text-[#525252]' : ''}`}>{ISO.test(f.value) ? fmtTime(f.value) : f.value}</dd></Fragment>))}</dl>
        </>}
      </div>}>
      <GroupedList key={item} listKey="audit" groupDefault="none" server={{ total: pg?.total ?? 0, distinct: distinctFrom(`/platform/audit?project_id=${projectId}&${params}`) }} isLoading={!pg && !isError}
        rows={items.map(a => ({ ...a, name: said(a), owner: a.by, updatedAt: a.at, status: null }))}
        emptyText={isError ? 'The change history could not be read' : 'No changes yet'}
        onRowClick={(a: any) => setSel(a)} activeId={sel?.id}
        columns={[
          { header: 'What changed', filter: true, minWidth: 320, serverKey: 'action', value: (a: any) => a.action, cell: (a: any) => <><span className="block whitespace-normal break-words">{a.name}</span>{detail(a) && <span className="block truncate text-[12px] leading-4 text-[#6f6f6f]" title={detail(a)}>{detail(a)}</span>}</> },
          { header: 'Who', width: '200px', serverKey: 'by', value: (a: any) => a.by, cell: (a: any) => <><span className="block truncate" title={a.by || undefined}>{a.by || '—'}</span>{actAs(a) && <span className="block truncate text-[12px] leading-4 text-[#6f6f6f]" title={actAs(a)}>{actAs(a)}</span>}</> },
          { header: 'When', width: '170px', serverKey: 'createdAt', type: 'date', value: (a: any) => a.at, cell: (a: any) => <span className="text-[#525252]">{fmtTime(a.at)}</span> },
          { header: 'Why', minWidth: 180, cell: (a: any) => <span className="text-[#525252]" title={why(a) || undefined}>{why(a)}</span> },
        ]} />
      </WorkArea>
    </PageContent>
  );
}
