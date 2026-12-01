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
  'rule.update': 'Edited rule', 'rule.delete': 'Deleted rule',
  'review.submit': 'Submitted for approval', 'review.approved': 'Approved', 'review.rejected': 'Rejected',
  'release.create': 'Created release', 'release.revoke': 'Revoked release', 'release.rollback': 'Rolled back',
  'release.promote': 'Promoted release', 'environment.pin': 'Set release in environment',
  'rollback.request': 'Requested rollback',
  'live_param.request': 'Requested live setting change', 'live_param.apply': 'Live setting change applied',
  'bundle.import': 'Imported bundle', 'member.add': 'Added member', 'member.update': 'Changed member role', 'member.remove': 'Removed member',
  'emergency.fix': 'Emergency fix in PROD', 'emergency.revert': 'Emergency revert in PROD', 'fixsession.summary': 'Fix session summary', 'access.update': 'Changed teams and permissions',
  'cowork.draft': 'Drafted with assistant', 'cowork.apply': 'Applied assistant draft', 'topic.cases.run': 'Ran cases',
};

function detail(a: any): string {
  const d = a.details || {};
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
  const { data = [] } = useQuery({
    queryKey: ['audit-trail', projectId, before],
    queryFn: () => api.get<any[]>(`/platform/audit?project_id=${projectId}&take=200${before ? `&before=${encodeURIComponent(before)}` : ''}`),
  });
  const rows = data.filter(a => !who || `${a.by} ${LABEL[a.action] || a.action} ${detail(a)}`.toLowerCase().includes(who.toLowerCase()));
  return (
    <PageContent>
      <PageHeader title="Audit trail" stats={[{ label: 'Entries', value: rows.length }]} />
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
            <tr key={a.id} className={`border-b border-border/60 ${a.details?.highlight || a.details?.fixSession ? 'bg-[#fff1f1]' : ''}`}>
              <td className="py-2 pr-4 whitespace-nowrap">{fmtTime(a.at)}</td>
              <td className="py-2 pr-4">{a.by || '-'}</td>
              <td className="py-2 pr-4">{LABEL[a.action] || a.action}</td>
              <td className="py-2 text-subtle">{detail(a)}</td>
            </tr>
          ))}
          {!rows.length && <tr><td colSpan={4} className="py-6 text-subtle">No entries</td></tr>}
        </tbody>
      </table>
    </PageContent>
  );
}
