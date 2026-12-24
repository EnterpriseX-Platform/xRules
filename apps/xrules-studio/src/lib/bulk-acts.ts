// What may be done with a bulk run, as the server asks it (platform/bulk setStatus): an editor of the project, and for a run that
// writes its answers to a table also the integration right, before it goes on.
export type BulkAct = 'pause' | 'resume' | 'cancel' | 'retry_errors';
type Run = { status: string; errored?: number; source?: { writeBack?: unknown } | null };

export function bulkActs(r: Run, role: string | null | undefined, mayIntegrate: boolean): BulkAct[] {
  if (!role || role === 'VIEWER') return [];                                   // also while the role is not known yet
  const goesOn = !r.source?.writeBack || mayIntegrate;
  return [r.status === 'RUNNING' && 'pause', ['PAUSED', 'FAILED'].includes(r.status) && goesOn && 'resume', ['RUNNING', 'PAUSED', 'QUEUED'].includes(r.status) && 'cancel',
    r.status === 'COMPLETED' && !!r.errored && goesOn && 'retry_errors'].filter(Boolean) as BulkAct[];
}
