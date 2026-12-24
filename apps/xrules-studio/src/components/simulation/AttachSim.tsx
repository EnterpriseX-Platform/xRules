'use client';
// Approval evidence: the simulation runs attached to this request, each a link to its results; while the request
// waits, anyone who may edit what it is about attaches a finished run of the project.
import { useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, rulesApi } from '@/lib/api';
import { Btn } from '@/components/pipeline/ui';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { useCan } from '@/lib/perms';
import { inProduct } from '@/lib/review-area';
import { mayAttach } from './may-attach';
import { pc, n0 } from './figures';

export function AttachSim({ review }: { review: any }) {
  const can = useCan({ projectId: review.projectId }); const qc = useQueryClient();
  // a rule or flow of a product is edited by the people of that product: the same two answers as the approval page reads
  const isFlow = review.targetType === 'decision_flow'; const pending = review.status === 'PENDING'; const of = pending && (isFlow || ['rule', 'split_change'].includes(review.targetType));
  const { data: it, isFetched: itKnown } = useQuery<any>({ queryKey: isFlow ? ['flow', review.targetId] : ['rule', review.targetId], enabled: of, retry: false, queryFn: () => isFlow ? api.get<any>(`/flows/${review.targetId}`) : rulesApi.get(review.targetId) });
  const topicId = review.targetType === 'topic' ? review.targetId : it?.topicId;
  // a rule or a flow says which product it is in; only a request about the product itself reads the product
  const { data: product, isFetched: productKnown } = useQuery<any>({ queryKey: ['topic', topicId], enabled: pending && review.targetType === 'topic', retry: false, queryFn: () => api.get<any>(`/platform/topics/${topicId}`) });
  const topic = review.targetType === 'topic' ? product : inProduct(it);
  const may = (!of || itKnown) && (review.targetType !== 'topic' || productKnown) && mayAttach(can, review, { type: it?.type, kind: it?.kind, tags: it?.tags, topicId, topic });
  const runs: any[] = review.evidence?.simulationRuns || [];
  const [pick, setPick] = useState('');
  const { data: all = [] } = useQuery({ queryKey: ['sim-runs', review.projectId], queryFn: () => api.get<any[]>(`/platform/sim-runs?project_id=${review.projectId}`), enabled: pending && may });
  const attach = useMutation({ mutationFn: (p: { id: string; detach?: boolean }) => api.post(`/platform/sim-runs/${p.id}/attach`, { reviewId: review.id, detach: p.detach }),
    onSuccess: () => { setPick(''); qc.invalidateQueries({ queryKey: ['reviews'] }); } });
  const opts = all.filter(r => r.status === 'COMPLETED' && !runs.some(x => x.id === r.id)).map(r => ({ value: r.id, label: r.name, hint: `${n0(r.total)} rows` }));
  if (!runs.length && !(pending && may)) return null;
  return (
    <div><div className="text-[14px] font-semibold text-[#161616] mb-2">Simulation runs</div>
      {runs.map(x => <div key={x.id} className="mb-2">
        <Link href={`/p/${review.projectId}/simulations/${x.id}`} className="text-[#0f62fe] hover:underline">{x.name}</Link>
        <div className="text-[13px] text-[#525252]">{n0(x.rows)} rows · approval {pc(x.aRate)} → {pc(x.bRate)} · {n0(x.approvedToDeclined)} approved to declined · {n0(x.declinedToApproved)} declined to approved{x.versions?.length && x.versions.every((v: any) => v.profit != null) ? ` · profit ${x.versions.map((v: any) => n0(v.profit)).join(' → ')}` : ''}</div>
        {pending && may && <button type="button" className="text-[13px] text-[#0f62fe] hover:underline" onClick={() => attach.mutate({ id: x.id, detach: true })}>Remove</button>}
      </div>)}
      {pending && may && <div className="space-y-2">
        <Dropdown id="rv-sim" value={pick} onChange={setPick} placeholder={opts.length ? 'Pick a finished run' : 'No finished runs'} options={opts} />
        <Btn kind="tertiary" disabled={!pick || attach.isPending} onClick={() => attach.mutate({ id: pick })}>Attach run</Btn>
        {attach.error && <div className="text-[13px] text-[#da1e28]">{String((attach.error as any).message)}</div>}
      </div>}
    </div>
  );
}
