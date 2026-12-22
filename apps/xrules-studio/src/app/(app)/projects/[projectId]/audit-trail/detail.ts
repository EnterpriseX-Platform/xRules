// The Detail column of the change history: what an entry says beside its label.
export function detail(a: any): string {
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
  if (a.action?.startsWith('tenant.safety.')) return `${d.before ? 'on' : 'off'} to ${d.after ? 'on' : 'off'}`;
  if (a.action?.startsWith('gate.')) return d.product || '';
  if (a.action?.startsWith('project.member.')) return [d.name, [d.from, d.to].filter(Boolean).map((r: string) => r.toLowerCase()).join(' to ')].filter(Boolean).join(' · ');
  return d.name ? String(d.name) : '';
}
