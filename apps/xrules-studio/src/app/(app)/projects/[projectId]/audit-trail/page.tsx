'use client';
import Link from 'next/link';
// Audit trail: who did what in this project (edits, submissions, approvals, releases, promotions, live parameters,
// rollbacks, member changes). Read-only for everyone who can see the project.
import { useState } from 'react';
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
  'bundle.import': 'Imported bundle', 'member.add': 'Added member', 'member.update': 'Changed member role', 'member.remove': 'Removed member',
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

export default function AuditTrailPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const [before, setBefore] = useState<string | undefined>();
  const [who, setWho] = useState('');
  const { data = [], isLoading } = useQuery({
    queryKey: ['audit-trail', projectId, before],
    queryFn: () => api.get<any[]>(`/platform/audit?project_id=${projectId}&take=200${before ? `&before=${encodeURIComponent(before)}` : ''}`),
  });
  // sign-ins and Act as are noise for an auditor: hidden unless asked for
  const [noise, setNoise] = useState(false);
  const isNoise = (a: any) => /^auth\./.test(String(a.action)) || /login|sign_?in|logout/.test(String(a.action));
  const rows = data.filter(a => noise || !isNoise(a)).filter(a => !who || `${a.by} ${a.details?.actAs?.by || ''} ${label(a.action)} ${detail(a)}`.toLowerCase().includes(who.toLowerCase()));
  return (
    <PageContent>
      <PageHeader title="Change history" stats={isLoading ? [] : [{ label: 'Entries', value: rows.length }]} />
      <div className="flex items-center gap-3 mb-4">
        <input className="input flex-1" aria-label="Filter" placeholder="Filter by person or action" value={who} onChange={e => setWho(e.target.value)} />
        <button type="button" role="switch" aria-checked={noise} onClick={() => setNoise(v => !v)} className="h-10 px-3 flex items-center gap-2 text-[14px] text-[#161616] hover:bg-[#e8e8e8] whitespace-nowrap">
          <span aria-hidden className={`w-8 h-4 rounded-full relative ${noise ? 'bg-[#0f62fe]' : 'bg-[#8d8d8d]'}`}><span className={`absolute top-0.5 h-3 w-3 rounded-full bg-white ${noise ? 'left-[18px]' : 'left-0.5'}`} /></span>
          Show sign-ins
        </button>
        {before && <button className="h-10 px-3 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => setBefore(undefined)}>Back to newest</button>}
      </div>
      <div className="bg-white overflow-x-auto">
      <table className="w-full text-[14px]" data-testid="audit-trail">
        <thead><tr className="text-left bg-[#e0e0e0]">
          <th className="px-4 h-10 font-semibold">When</th><th className="px-4 font-semibold">Who</th><th className="px-4 font-semibold">What</th><th className="px-4 font-semibold">Detail</th><th className="px-4 font-semibold">Why</th><th className="px-4 font-semibold">Item</th>
        </tr></thead>
        <tbody>
          {rows.map(a => (
            <tr key={a.id} className={`border-t border-[#e0e0e0] ${a.details?.highlight || a.details?.fixSession ? 'bg-[#fff1f1]' : a.details?.actAs || a.details?.testingMode || String(a.action).startsWith('auth.act_as') ? 'bg-[#f4f4f4]' : ''}`} data-act-as={a.details?.actAs ? 'true' : undefined}>
              <td className="px-4 py-2 whitespace-nowrap align-top">{fmtTime(a.at)}</td>
              <td className="px-4 py-2 align-top">{a.by || '—'}{a.details?.actAs && <span className="block text-[12px] text-[#525252]">acting, signed in as {a.details.actAs.by}</span>}</td>
              <td className="px-4 py-2 align-top">{label(a.action)}</td>
              <td className="px-4 py-2 align-top text-[#525252]">{detail(a)}</td>
              <td className="px-4 py-2 align-top text-[#525252]">{why(a)}</td>
              <td className="px-4 py-2 align-top whitespace-nowrap">{itemHref(a, projectId) ? <Link prefetch={false} href={itemHref(a, projectId)!} className="text-[#0f62fe] hover:underline">{a.details?.executionId ? 'Decision trace' : 'Open'}</Link> : ''}</td>
            </tr>
          ))}
          {!rows.length && !isLoading && <tr><td colSpan={6} className="px-4 py-6 text-[#525252]">No entries</td></tr>}
        </tbody>
      </table>
      {data.length >= 200 && <button type="button" className="w-full h-10 px-4 text-left text-[14px] text-[#0f62fe] border-t border-[#e0e0e0] hover:bg-[#e8e8e8]" onClick={() => setBefore(String(data[data.length - 1].at))}>Show older entries</button>}
      </div>
    </PageContent>
  );
}
