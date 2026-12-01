'use client';
// A simulation run opens on its product's Simulation page, at its results (links from approvals and lists).
import { useEffect } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { api } from '@/lib/api';

export default function SimulationRunPage() {
  const { projectId, runId } = useParams<{ projectId: string; runId: string }>(); const router = useRouter();
  useEffect(() => { api.get<any>(`/platform/sim-runs/${runId}`).then(r => router.replace(`/p/${projectId}/topics/${r.topicId}/simulation?run=${runId}`)).catch(() => {}); }, [runId]); // eslint-disable-line react-hooks/exhaustive-deps
  return <div className="page-pad text-[14px] text-[#525252]">Opening the run</div>;
}
