'use client';
// Waiting approval locks the item: one line saying so, and Withdraw to edit (the submitter or an admin).
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/store';
import { usePerms } from '@/lib/perms';

export function PendingLock({ projectId, targetType, targetId, invalidate }: { projectId: string; targetType: string; targetId: string; invalidate: any[] }) {
  const qc = useQueryClient(); const me = useAuth(s => s.user); const perms = usePerms();
  const { data: revs = [] } = useQuery({ queryKey: ['reviews', projectId], queryFn: () => api.get<any[]>(`/platform/reviews?project_id=${projectId}`) });
  const rv = (revs as any[]).find(r => r.targetType === targetType && r.targetId === targetId && r.status === 'PENDING');
  const own = !!rv && rv.submittedBy === (me?.email || me?.id);
  const withdraw = useMutation({ meta: { silent: true }, mutationFn: () => api.post(`/platform/reviews/${rv.id}/withdraw`, { note: 'Withdrawn to edit' }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: invalidate }); qc.invalidateQueries({ queryKey: ['reviews'] }); } });
  return (
    <div role="status" data-testid="pending-lock" className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2 border-l-[3px] border-[#f1c21b] bg-[#fcf4d6] px-4 py-3 text-[14px] text-[#161616]">
      <span><b className="font-semibold">Locked · waiting for approval.</b> The approver sees this version; it cannot be edited.</span>
      {rv && (own || perms.admin) && <button type="button" className="text-[#0f62fe] hover:underline disabled:opacity-40" disabled={withdraw.isPending} onClick={() => withdraw.mutate()}>Withdraw to edit</button>}
      {withdraw.error && <span className="text-[#da1e28]">{String((withdraw.error as any).message)}</span>}
    </div>
  );
}
