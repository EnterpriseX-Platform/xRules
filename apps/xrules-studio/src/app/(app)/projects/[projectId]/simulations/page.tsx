'use client';
// Every large-scale simulation of the project's products (Testing › Simulations); each opens on its product's Simulation page.
import { useParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { PageHead } from '@/components/pipeline/ui';
import { RunsTable } from '@/components/simulation/SimRun';

export default function SimulationsPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const { data: runs = [] } = useQuery({ queryKey: ['sim-runs', projectId], queryFn: () => api.get<any[]>(`/platform/sim-runs?project_id=${projectId}`), refetchInterval: 5000 });
  return (
    <div className="page-pad">
      <PageHead title="Simulations" />
      <RunsTable runs={runs} projectId={projectId} showTopic href={r => `/p/${projectId}/simulations/${r.id}`} />
    </div>
  );
}
