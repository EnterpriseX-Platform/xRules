'use client';
// Waiting for approval locks the item: one line that says so, who has to act, the request, and Withdraw to edit for whoever the server lets do it.
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { afterGoLive } from '@/lib/after-live';

export type WaitsOn = { id: string; by: string; at: string; signOff: boolean; changed?: boolean; waitingOn: string; mayWithdraw: boolean } | null;
export const waitsOnKey = (targetType: string, targetId: string) => ['reviews', 'waits-on', targetType, targetId];

export function PendingLock({ projectId, targetType, targetId }: { projectId: string; targetType: 'rule' | 'topic'; targetId: string }) {
  const qc = useQueryClient(); const act = 'text-[#0f62fe] hover:underline disabled:opacity-40';
  const { data: w } = useQuery({ queryKey: waitsOnKey(targetType, targetId), queryFn: () => api.get<WaitsOn>(`/platform/waiting/${targetType}/${targetId}`) });
  const withdraw = useMutation({ meta: { silent: true }, mutationFn: () => api.post(`/platform/reviews/${w!.id}/withdraw`, { note: 'Withdrawn to edit' }), onSuccess: () => afterGoLive(qc, projectId) });
  return (
    <div role="status" data-testid="pending-lock" className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2 border border-[#f1c21b] rounded bg-[#fcf4d6] px-4 py-3 text-[14px] text-[#161616]">
      <b className="font-semibold">Locked · waiting for approval</b>
      {w && <><span>{w.changed ? <>Changed since it was sent. {w.waitingOn === 'you' ? <b className="font-semibold">Your turn</b> : <>Waiting on <b className="font-semibold">{w.waitingOn}</b></>} to withdraw it and send it again</> : <>{w.waitingOn === 'you' ? <b className="font-semibold">Your turn{w.signOff ? ' to sign off' : ''}</b> : <>Waiting on <b className="font-semibold">{w.waitingOn}</b>{w.signOff ? ' to sign off' : ''}</>}, sent by {w.by}</>}</span>
        <Link href={`/p/${projectId}/approvals?review=${w.id}`} className={act}>Open the request</Link>
        {w.mayWithdraw && <button type="button" className={act} disabled={withdraw.isPending} onClick={() => withdraw.mutate()}>Withdraw to edit</button>}</>}
      {withdraw.error && <span role="alert" className="text-[#da1e28]">{String((withdraw.error as any).message)}</span>}
    </div>
  );
}
