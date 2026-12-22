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
import { fmtTime } from '@/components/pipeline/ui';

const LABEL: Record<string, string> = {
  'auth.act_as.start': 'Started acting as another user', 'auth.act_as.end': 'Returned from act-as', 'tenant.testing.update': 'Changed testing settings',
  'rule.update': 'Edited rule', 'rule.delete': 'Deleted rule',
  'review.submit': 'Submitted for approval', 'review.approved': 'Approved', 'review.rejected': 'Rejected',
  'release.create': 'Created release', 'release.revoke': 'Revoked release', 'release.restore': 'Undid revoke', 'release.rollback': 'Rolled back',
  'release.promote': 'Promoted release', 'environment.pin': 'Set release in environment',
  'rollback.request': 'Requested rollback',
  'live_param.request': 'Requested live setting change', 'live_param.apply': 'Live setting change applied',
  'bundle.import': 'Imported bundle', 'member.add': 'Added member', 'member.update': 'Changed member role', 'member.remove': 'Removed member', 'api_key.delete': 'Deleted API key',
  'emergency.fix': 'Emergency fix in PROD', 'emergency.revert': 'Emergency revert in PROD', 'fixsession.summary': 'Fix session summary', 'access.update': 'Changed teams and permissions',
  'cowork.draft': 'Drafted with assistant', 'cowork.apply': 'Applied assistant draft', 'topic.cases.run': 'Ran cases',
  'fixsession.request': 'Asked for a fix session', 'fixsession.confirm': 'Confirmed fix session', 'fixsession.start': 'Started fix session',
  'fixsession.end': 'Ended fix session', 'fixsession.expired': 'Fix session ran out of time',
  'unit.release.create': 'Created release of a unit', 'unit.release.approve': 'Approved unit release', 'unit.activate.request': 'Asked to put a release live',
  'unit.activate.scheduled': 'Scheduled a release to go live', 'unit.canary.start': 'Started a partial rollout', 'unit.classify': 'Changed unit contents',
  'unit.export': 'Exported unit', 'unit.import.apply': 'Imported unit', 'unit.rollback.request': 'Requested unit rollback', 'unit.smoke': 'Ran smoke check',
  'experiment.create': 'Started champion / challenger', 'experiment.change': 'Changed champion / challenger', 'experiment.remove': 'Removed champion / challenger',
  'experiment.request.promote': 'Asked to make the challenger the champion',
  'gate.config': 'Changed go-live checks', 'gate.run': 'Ran go-live checks', 'gate.submitted': 'Submitted for go-live', 'gate.signoff': 'Signed off go-live',
  'gate.drill': 'Recorded rollback drill', 'gate.loadtest': 'Recorded load test', 'scorecard.new_version': 'New scorecard version', 'flow.success': 'Flow ran',
};
// Codes without a label still read as words, never as dotted codes.
const words = (code: string) => { const t = String(code || '').replace(/[._]+/g, ' ').trim(); return t ? t[0].toUpperCase() + t.slice(1) : '-'; };
const label = (code: string) => LABEL[code] || words(code);

function detail(a: any): string {
  const d = a.details || {};
  const extra = d.testingMode ? 'Self-approved in testing mode' : '';
  const base = baseDetail(a, d);
  return [base, extra].filter(Boolean).join(' · ');
}

function baseDetail(a: any, d: any): string {
  if (a.action === 'auth.act_as.start') return `as ${d.target}${d.teams?.length ? ` (${d.teams.join(', ')})` : ''}`;
  if (a.action === 'release.promote') return `to ${d.to}`;
  if (a.action === 'environment.pin') return `${d.environment}: ${d.release}`;
  if (a.action?.startsWith('release.')) return d.name || '';
  if (a.action?.startsWith('member.')) return [d.email, d.role, d.to?.role, d.to?.canApprove !== undefined ? `approver ${d.to.canApprove ? 'on' : 'off'}` : '', d.to?.canTune !== undefined ? `live settings ${d.to.canTune ? 'on' : 'off'}` : ''].filter(Boolean).join(' · ');
  if (a.action?.startsWith('live_param.')) return (d.changes || []).map((c: any) => `${c.name} · ${c.product}: ${c.from ?? '-'} to ${c.to}`).join('; ');
  if (a.action === 'fixsession.summary') return `${d.reason}${d.ticket ? ` · ${d.ticket}` : ''} · ${d.summary?.changes?.length ?? 0} changes · owners told: ${(d.summary?.notify || []).join(', ')}`;
  if (d.fixSession) return `Fix session: ${d.reason}`;
  if (a.action === 'api_key.delete') return [d.name, d.prefix, d.systemName].filter(Boolean).join(' · ');
  if (a.action === 'rule.update') return d.version ? `version ${d.version}` : '';
  return '';
}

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
  const { data: pg } = useQuery({ queryKey: ['audit-trail', projectId, params], queryFn: () => api.get<any>(`/platform/audit?project_id=${projectId}&${params}`), placeholderData: (p: any) => p });
  const isNoise = (a: any) => /^auth\./.test(String(a.action)) || /login|sign_?in|logout/.test(String(a.action));
  const items = ((pg?.items || []) as any[]).filter(a => noise || !isNoise(a));
  return (
    <PageContent>
      <PageHeader title="Audit trail" actions={<button type="button" role="switch" aria-checked={noise} onClick={() => setNoise(v => !v)} className="h-10 px-3 flex items-center gap-2 text-[14px] text-[#161616] hover:bg-[#e8e8e8] whitespace-nowrap">
        <span aria-hidden className={`w-8 h-4 rounded-full relative ${noise ? 'bg-[#0f62fe]' : 'bg-[#8d8d8d]'}`}><span className={`absolute top-0.5 h-3 w-3 rounded-full bg-white ${noise ? 'left-[18px]' : 'left-0.5'}`} /></span>Show sign-ins</button>} />
      <GroupedList listKey={'audit' as any} groupDefault="none" server={{ total: pg?.total ?? 0, nextCursor: pg?.nextCursor ?? null, distinct: distinctFrom(`/platform/audit?project_id=${projectId}&${params}`) }} isLoading={!pg}
        rows={items.map(a => ({ ...a, name: label(a.action), owner: a.by, updatedAt: a.at, status: null }))}
        emptyText="No entries"
        onRowClick={(a: any) => setSel(a)}
        columns={[
          { header: 'When', width: '170px', serverKey: 'createdAt', type: 'date', value: (a: any) => a.at, cell: (a: any) => fmtTime(a.at) },
          { header: 'Who', width: '200px', cell: (a: any) => <>{a.by || '—'}{a.details?.actAs && <span className="block text-[12px] text-[#525252]">acting, signed in as {a.details.actAs.by}</span>}</> },
          { header: 'What', serverKey: 'action', value: (a: any) => a.action, cell: (a: any) => label(a.action) },
          { header: 'Detail', cell: (a: any) => <span className="text-[#525252]" title={detail(a)}>{detail(a)}</span> },
          { header: 'Why', cell: (a: any) => <span className="text-[#525252]" title={why(a)}>{why(a)}</span> },
          { header: 'Item', width: '120px', cell: (a: any) => itemHref(a, projectId) ? <Link prefetch={false} href={itemHref(a, projectId)!} className="text-[#0f62fe] hover:underline">{a.details?.executionId ? 'Decision trace' : 'Open'}</Link> : '' },
        ]} />
      {sel && <div className="fixed right-0 top-12 bottom-0 z-40 w-[420px] bg-white border-l border-[#e0e0e0] shadow-[0_2px_6px_rgba(0,0,0,0.3)] p-4 overflow-auto text-[14px]">
        <div className="flex items-start gap-2 mb-3"><h3 className="m-0 flex-1 text-[16px]">{label(sel.action)}</h3><button type="button" className="h-8 px-3 text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => setSel(null)}>Close</button></div>
        <div className="text-[13px] text-[#525252] mb-3">{fmtTime(sel.at)} · {sel.by || '—'}</div>
        {why(sel) && <div className="mb-3"><div className="text-[12px] text-[#525252]">Why</div>{why(sel)}</div>}
        {/* what changed: before → after when the entry carries it, else every recorded field */}
        <div className="text-[12px] text-[#525252] mb-1">What changed</div>
        <dl className="m-0 grid grid-cols-[140px_1fr] gap-x-3 gap-y-1 text-[13px]">{Object.entries(sel.details || {}).filter(([k]) => !['projectId', 'actAs', 'highlight'].includes(k)).map(([k, v]: [string, any]) => (
          <Fragment key={k}><dt className="text-[#525252] break-words">{k}</dt><dd className="m-0 break-words">{v && typeof v === 'object' && ('from' in v || 'to' in v) ? `${JSON.stringify(v.from ?? '—')} → ${JSON.stringify(v.to ?? '—')}` : typeof v === 'object' ? JSON.stringify(v) : String(v)}</dd></Fragment>))}</dl>
        {itemHref(sel, projectId) && <Link className="inline-block mt-4" href={itemHref(sel, projectId)!}>Open the item</Link>}
      </div>}
    </PageContent>
  );
}
