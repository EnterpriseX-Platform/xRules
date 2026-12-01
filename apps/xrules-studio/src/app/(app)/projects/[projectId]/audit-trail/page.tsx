'use client';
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

export default function AuditTrailPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const [before, setBefore] = useState<string | undefined>();
  const [who, setWho] = useState('');
  const { data = [], isLoading } = useQuery({
    queryKey: ['audit-trail', projectId, before],
    queryFn: () => api.get<any[]>(`/platform/audit?project_id=${projectId}&take=200${before ? `&before=${encodeURIComponent(before)}` : ''}`),
  });
  const rows = data.filter(a => !who || `${a.by} ${a.details?.actAs?.by || ''} ${label(a.action)} ${detail(a)}`.toLowerCase().includes(who.toLowerCase()));
  return (
    <PageContent>
      <PageHeader title="Audit trail" stats={isLoading ? [] : [{ label: 'Entries', value: rows.length }]} />
      <div className="flex items-center gap-3 mb-4">
        <input className="input flex-1" aria-label="Filter" placeholder="Filter by person or action" value={who} onChange={e => setWho(e.target.value)} />
        {data.length >= 200 && <button className="btn-outline text-xs" onClick={() => setBefore(String(data[data.length - 1].at))}>Older</button>}
        {before && <button className="btn-ghost text-xs" onClick={() => setBefore(undefined)}>Newest</button>}
      </div>
      <table className="w-full text-sm" data-testid="audit-trail">
        <thead><tr className="text-left text-subtle border-b border-border">
          <th className="py-2 pr-4 font-medium">When</th><th className="py-2 pr-4 font-medium">Who</th><th className="py-2 pr-4 font-medium">What</th><th className="py-2 font-medium">Detail</th>
        </tr></thead>
        <tbody>
          {rows.map(a => (
            <tr key={a.id} className={`border-b border-border/60 ${a.details?.highlight || a.details?.fixSession ? 'bg-[#fff1f1]' : a.details?.actAs || a.details?.testingMode || String(a.action).startsWith('auth.act_as') ? 'bg-[#f6f2ff]' : ''}`} data-act-as={a.details?.actAs ? 'true' : undefined}>
              <td className="py-2 pr-4 whitespace-nowrap">{fmtTime(a.at)}</td>
              <td className="py-2 pr-4">{a.by || '-'}{a.details?.actAs && <span className="block text-[12px] text-[#6929c4]">via act-as by {a.details.actAs.by}</span>}</td>
              <td className="py-2 pr-4">{label(a.action)}</td>
              <td className="py-2 text-subtle">{detail(a)}</td>
            </tr>
          ))}
          {!rows.length && !isLoading && <tr><td colSpan={4} className="py-6 text-subtle">No entries</td></tr>}
        </tbody>
      </table>
    </PageContent>
  );
}
