'use client';
// One dashboard, viewed or edited.
import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { api } from '@/lib/api';
import { Dashboard } from '@/components/dash/Dashboard';
import { Dash } from '@/components/dash/model';

export default function DashboardPage() {
  const { projectId, id } = useParams<{ projectId: string; id: string }>();
  const [d, setD] = useState<Dash | null>(null); const [err, setErr] = useState<string>();
  useEffect(() => { api.get<Dash>(`/platform/dashboards/${id}`).then(setD).catch(e => setErr(e.message)); }, [id]);
  return <div className="page-pad">{err ? <div className="text-[14px] text-[#da1e28]">{err}</div> : d ? <Dashboard projectId={projectId} initial={d} /> : null}</div>;
}
