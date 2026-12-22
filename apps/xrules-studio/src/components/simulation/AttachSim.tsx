'use client';
// Approval evidence: the simulation runs attached to this request, each a link to its results; while the request
// waits, anyone who may edit what it is about attaches a finished run of the project.
import { useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { Btn } from '@/components/pipeline/ui';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { useCan } from '@/lib/perms';
import { requestAreas } from '@/lib/review-area';
import { pc, n0 } from './SimRun';

export function AttachSim({ review }: { review: any }) {
  const can = useCan({ projectId: review.projectId }); const qc = useQueryClient();
  // nobody edits a release or a live setting: the server then asks for the product that was run
  const mayAttach = requestAreas(review).every(x => can(['release', 'live_params'].includes(x.area) ? 'products' : x.area, 'edit', x.at));
  const runs: any[] = review.evidence?.simulationRuns || [];
  const pending = review.status === 'PENDING';
  const [pick, setPick] = useState('');
  const { data: all = [] } = useQuery({ queryKey: ['sim-runs', review.projectId], queryFn: () => api.get<any[]>(`/platform/sim-runs?project_id=${review.projectId}`), enabled: pending && mayAttach });
  const attach = useMutation({ mutationFn: (p: { id: string; detach?: boolean }) => api.post(`/platform/sim-runs/${p.id}/attach`, { reviewId: review.id, detach: p.detach }),
    onSuccess: () => { setPick(''); qc.invalidateQueries({ queryKey: ['reviews'] }); } });
  const opts = all.filter(r => r.status === 'COMPLETED' && !runs.some(x => x.id === r.id)).map(r => ({ value: r.id, label: r.name, hint: `${n0(r.total)} rows` }));
  if (!runs.length && !(pending && mayAttach)) return null;
  return (
    <div><div className="text-[14px] font-semibold text-[#161616] mb-2">Simulation runs</div>
      {runs.map(x => <div key={x.id} className="mb-2">
        <Link href={`/p/${review.projectId}/simulations/${x.id}`} className="text-[#0f62fe] hover:underline">{x.name}</Link>
        <div className="text-[13px] text-[#525252]">{n0(x.rows)} rows · approval {pc(x.aRate)} → {pc(x.bRate)} · {n0(x.approvedToDeclined)} approved to declined · {n0(x.declinedToApproved)} declined to approved</div>
        {pending && mayAttach && <button type="button" className="text-[13px] text-[#0f62fe] hover:underline" onClick={() => attach.mutate({ id: x.id, detach: true })}>Remove</button>}
      </div>)}
      {pending && mayAttach && <div className="space-y-2">
        <Dropdown id="rv-sim" value={pick} onChange={setPick} placeholder={opts.length ? 'Pick a finished run' : 'No finished runs'} options={opts} />
        <Btn kind="tertiary" disabled={!pick || attach.isPending} onClick={() => attach.mutate({ id: pick })}>Attach run</Btn>
        {attach.error && <div className="text-[13px] text-[#da1e28]">{String((attach.error as any).message)}</div>}
      </div>}
    </div>
  );
}
