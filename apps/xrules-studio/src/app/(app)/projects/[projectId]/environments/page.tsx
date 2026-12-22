'use client';
// Environments are the stage table of Releases: what runs in each, New environment and Choose another release in "…".
import { useEffect } from 'react';
import { useParams, useRouter } from 'next/navigation';

export default function EnvironmentsPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const router = useRouter();
  useEffect(() => { router.replace(`/p/${projectId}/releases`); }, [projectId]); // eslint-disable-line react-hooks/exhaustive-deps
  return <div className="page-pad" aria-busy="true"><div className="h-9 w-64 bg-[#e0e0e0]" /></div>;
}
