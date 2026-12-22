'use client';
// Compare two simulation runs of this project (moved here from Decision traces, whose old addresses lead here).
import { useParams } from 'next/navigation';
import { CompareRuns } from '@/components/simulation/CompareRuns';

export default function ComparePage() {
  const { projectId } = useParams<{ projectId: string }>();
  return <CompareRuns projectId={projectId} />;
}
