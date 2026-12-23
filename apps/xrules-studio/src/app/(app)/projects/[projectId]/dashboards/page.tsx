'use client';
// Dashboards: the person's own and the team's, and the starter templates to begin from. New makes a blank one on a
// chosen source; Duplicate copies a template or a dashboard into a new one.
import { useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { api } from '@/lib/api';
import { PageHead, Table, Td, Tag, Btn, fmtTime } from '@/components/pipeline/ui';
import { Empty } from '@/components/ui/frame';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { useDashboards, useMayKeep } from '@/components/dash/Dashboard';
import { blankDashboard, Dash, SOURCES } from '@/components/dash/model';

export default function DashboardsPage() {
  const { projectId } = useParams<{ projectId: string }>(); const r = useRouter();
  const { list, starters } = useDashboards(projectId);
  const [kind, setKind] = useState('decisions'); const mayKeep = useMayKeep(projectId);
  const copy = async (d: Dash, name?: string) => {
    const x = await api.post<Dash>('/platform/dashboards', { ...d, id: undefined, starter: undefined, template: false, projectId, name: name || `${d.name} (copy)` });
    r.push(`/p/${projectId}/dashboards/${x.id}`);
  };
  const src = (d: Dash) => SOURCES.find(s => s.value === d.source?.kind)?.label || '—';
  return (
    <div className="page-pad">
      <PageHead title="Dashboards" actions={mayKeep && <div className="w-[260px]"><Dropdown value={kind} onChange={setKind} options={SOURCES.filter(s => s.value !== 'simulation')} /></div>}
        primary={mayKeep && <Btn onClick={() => copy(blankDashboard({ kind: kind as any }), 'New dashboard')}>New dashboard</Btn>} />
      <Table head={['Dashboard', 'Shows', 'Shared', { label: 'Widgets', right: true }, 'Tags', 'Updated', '']} empty={!list.length ? <Empty>No dashboards yet</Empty> : null}>
        {list.map(d => <tr key={d.id}>
          <Td><Link href={`/p/${projectId}/dashboards/${d.id}`} className="text-[#0f62fe] hover:underline">{d.name}</Link>{d.template && <span className="ml-2"><Tag>Template</Tag></span>}</Td>
          <Td>{src(d)}</Td><Td>{d.shared ? 'Team' : 'Only you'}</Td><Td className="text-right">{(d.widgets || []).length}</Td><Td className="max-w-[200px] truncate"><span title={(d.tags || []).join(', ')}>{(d.tags || []).join(', ')}</span></Td><Td>{fmtTime(d.updatedAt)}</Td>
          <Td>{mayKeep && <button className="text-[#0f62fe] hover:underline text-[14px]" onClick={() => copy(d)}>Duplicate</button>}</Td>
        </tr>)}
      </Table>
      <h2 className="text-[16px] text-[#161616] mt-6 mb-2">Starter templates</h2>
      <Table head={['Template', 'Shows', { label: 'Widgets', right: true }, '']}>
        {starters.map(d => <tr key={d.id}><Td>{d.name}</Td><Td>{src(d)}</Td><Td className="text-right">{d.widgets.length}</Td>
          <Td>{d.source.kind !== 'simulation' ? mayKeep && <button className="text-[#0f62fe] hover:underline text-[14px]" onClick={() => copy(d, d.name)}>Use</button> : <span className="text-[13px] text-[#525252]">Opens on a simulation run</span>}</Td></tr>)}
      </Table>
    </div>
  );
}
