'use client';
// A simulation run opens on its product's Simulation page, at its results (links from approvals and lists).
import { useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { api } from '@/lib/api';
import { NoView, notYours } from '@/components/layout/NoView';
import { Notice } from '@/components/pipeline/ui';

export default function SimulationRunPage() {
  const { projectId, runId } = useParams<{ projectId: string; runId: string }>(); const router = useRouter(); const [err, setErr] = useState<unknown>(null);
  useEffect(() => { api.get<any>(`/platform/sim-runs/${runId}`).then(r => router.replace(`/p/${projectId}/topics/${r.topicId}/simulation?run=${runId}`)).catch(setErr); }, [runId]); // eslint-disable-line react-hooks/exhaustive-deps
  if (err) return notYours(err) ? <NoView says={notYours(err)!} /> : <div className="page-pad"><Notice kind="error">{String((err as any).message)}</Notice></div>;
  return <div className="page-pad text-[14px] text-[#525252]">Opening the run</div>;
}
