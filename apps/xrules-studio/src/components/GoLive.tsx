'use client';
// The one button that takes a change live. With approval on (the default) it asks why and requests approval; the approver
// reads the reason beside the changed lines, and approving publishes. With approval off it publishes directly.
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, tenantApi } from '@/lib/api';
import { afterGoLive } from '@/lib/after-live';
import { toastChanged } from '@/lib/listRemove';
import { Modal } from '@/components/pipeline/ui';
import type { WaitsOn } from '@/components/PendingLock';

/** Drafts of colleagues are no part of a request: test cases that write or send run once more without them when it is sent. The person knows before. */
export function RunsAgain({ targetType, targetId, className = '' }: { targetType: string; targetId: string; className?: string }) {
  const { data } = useQuery({ queryKey: ['sending', targetType, targetId], staleTime: 0, gcTime: 0, retry: false, queryFn: () => api.get<any>(`/platform/tests/target/${targetType}/${targetId}/sending`) }); const again = data?.again;
  return again ? <div data-testid="runs-again" className={`text-[14px] text-[#525252] break-words ${className}`}>{`Submitting runs ${again.cases} test case${again.cases === 1 ? '' : 's'} once more ${again.without}: they write to or call another system`}</div> : null;
}

export function GoLive({ targetType, targetId, reviewState, onPublish, publishing, disabled, publishLabel = 'Publish', submitLabel = 'Submit for approval', invalidate = [] }: {
  targetType: 'rule' | 'decision_flow' | 'api_spec' | 'model_version'; targetId: string; reviewState?: string | null;
  onPublish: () => void; publishing?: boolean; disabled?: boolean; publishLabel?: string; submitLabel?: string; invalidate?: any[][];
}) {
  const qc = useQueryClient();
  const { data: t } = useQuery({ queryKey: ['tenant'], queryFn: tenantApi.current, staleTime: 60_000 });
  const required = (t as any)?.requireApproval !== false;
  const [asking, setAsking] = useState(false); const [why, setWhy] = useState('');
  const opener = useRef<HTMLButtonElement>(null); const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (asking) { const h = setTimeout(() => box.current?.focus(), 60); return () => clearTimeout(h); } }, [asking]);
  const close = () => { setAsking(false); requestAnimationFrame(() => opener.current?.focus()); };
  const request = useMutation({ meta: { silent: true },
    mutationFn: () => api.post<any>('/platform/reviews', { targetType, targetId, ...(why.trim() && { note: why.trim() }) }),
    onSuccess: r => { setAsking(false); setWhy('');
      // who acts first is the server's to say: a sign-off can come before the approval
      const said = /validation/i.test(submitLabel) ? 'Sent for validation' : 'Sent for approval'; const link = r?.id && r?.projectId ? { href: `/p/${r.projectId}/approvals?review=${r.id}`, label: 'Open' } : undefined;
      void api.get<WaitsOn>(`/platform/waiting/${targetType}/${targetId}`).catch(() => null).then(w => toastChanged(w?.waitingOn && w.waitingOn !== 'you' ? `${said} · now waiting on ${w.waitingOn}${w.signOff ? ' to sign off' : ''}` : said, link));
      invalidate.forEach(k => qc.invalidateQueries({ queryKey: k })); afterGoLive(qc, r?.projectId); },
  });
  const state = String(reviewState || '').toUpperCase();
  const btn = 'h-9 rounded px-3.5 text-[13px] bg-[#0f62fe] text-white hover:bg-[#0353e9] whitespace-nowrap disabled:bg-[#c6c6c6] flex items-center gap-2';

  if (!required) return <button type="button" className={btn} disabled={disabled || publishing} onClick={onPublish}>{publishLabel}</button>;
  if (state === 'PENDING') return (
    <span className="h-10 inline-flex items-center text-[14px] text-[#525252] whitespace-nowrap">In review</span>
  );
  return (
    <span className="inline-flex items-center gap-2">
      {state === 'REJECTED' && <span className="text-[13px] text-[#a2191f] whitespace-nowrap">Sent back</span>}
      <button ref={opener} type="button" className={btn} disabled={disabled || request.isPending} onClick={() => { request.reset(); setAsking(true); }}>
        {submitLabel}
      </button>
      {/* on the page itself: this button stands in a sticky head, which would hold the dialog under the menu */}
      {asking && createPortal(
        <Modal title={submitLabel} onClose={close} onSubmit={() => request.mutate()} submitLabel={request.isPending ? 'Sending' : submitLabel} submitDisabled={request.isPending} error={request.error ? String((request.error as any).message) : null}>
          <div><label htmlFor="gl-why" className="block text-[12px] text-[#525252] mb-1.5">Why</label>
            <textarea ref={box} id="gl-why" rows={5} value={why} onChange={e => setWhy(e.target.value)} className="block w-full bg-[#f4f4f4] border-b border-[#8d8d8d] px-3 py-2 text-[14px] outline-none focus:outline focus:outline-2 focus:outline-[#0f62fe] focus:-outline-offset-2" /></div>
          {(targetType === 'rule' || targetType === 'decision_flow') && <RunsAgain targetType={targetType} targetId={targetId} className="mt-4" />}
        </Modal>, document.body)}
    </span>
  );
}
