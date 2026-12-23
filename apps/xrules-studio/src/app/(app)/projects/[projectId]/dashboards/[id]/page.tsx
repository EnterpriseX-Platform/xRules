'use client';
// One dashboard, viewed or edited.
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { api } from '@/lib/api';
import { Notice, PageHead } from '@/components/pipeline/ui';
import { Dashboard } from '@/components/dash/Dashboard';
import { Dash } from '@/components/dash/model';

export default function DashboardPage() {
  const { projectId, id } = useParams<{ projectId: string; id: string }>();
  const [d, setD] = useState<Dash | null>(null); const [err, setErr] = useState<string>();
  useEffect(() => { setErr(undefined); api.get<Dash>(`/platform/dashboards/${id}`).then(setD).catch(e => setErr(e.message)); }, [id]);
  if (d && !err) return <div className="page-pad"><Dashboard projectId={projectId} initial={d} /></div>;
  return <div className="page-pad"><PageHead title="Dashboard" sub={<Link href={`/p/${projectId}/dashboards`} className="text-[#0f62fe] hover:underline">Dashboards</Link>} />{err ? <Notice kind="error">{err}</Notice> : <div className="h-64 bg-white" aria-busy="true" />}</div>;
}
