'use client';
// One simulation run, opened from Simulations or from an approval's evidence.
import { useParams } from 'next/navigation';
import { SimRun } from '@/components/simulation/SimRun';

export default function SimulationRunPage() {
  const { projectId, runId } = useParams<{ projectId: string; runId: string }>();
  return <div className="page-pad max-w-[1280px]"><h1 className="text-[28px] leading-9 text-[#161616] mb-4">Simulation</h1><SimRun id={runId} projectId={projectId} /></div>;
}
