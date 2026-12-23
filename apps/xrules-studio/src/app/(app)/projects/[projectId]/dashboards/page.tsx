'use client';
// Dashboards: the person's own and the team's, then the starter templates to begin from. New asks for a name and what it
// shows; Duplicate copies a template or a dashboard into a new one.
import { useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useMutation } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { PageHead, Table, Td, Btn, Input, Modal, Notice, fmtTime } from '@/components/pipeline/ui';
import { Empty } from '@/components/ui/frame';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { useDashboards, useMayKeep } from '@/components/dash/Dashboard';
import { blankDashboard, Dash, SOURCES } from '@/components/dash/model';

const cell = '!whitespace-normal break-words py-2 leading-5'; const small = 'text-[12.5px] leading-[18px] text-[#525252]';

export default function DashboardsPage() {
  const { projectId } = useParams<{ projectId: string }>(); const r = useRouter();
  const { list, starters, ready, error } = useDashboards(projectId); const mayKeep = useMayKeep(projectId);
  const [making, setMaking] = useState(false); const [name, setName] = useState(''); const [kind, setKind] = useState('decisions');
  const copy = useMutation({ meta: { silent: true }, mutationFn: (x: { d: Dash; name: string }) => api.post<Dash>('/platform/dashboards', { ...x.d, id: undefined, starter: undefined, template: false, projectId, name: x.name }),
    onSuccess: x => r.push(`/p/${projectId}/dashboards/${x.id}`) });
  const failed = copy.error ? String((copy.error as Error).message) : null;
  const facts = (d: Dash) => [SOURCES.find(s => s.value === d.source?.kind)?.label, `${(d.widgets || []).length} widget${(d.widgets || []).length === 1 ? '' : 's'}`, d.template && 'template', ...(d.tags || [])].filter(Boolean).join(' · ');
  return (
    <div className="page-pad">
      <PageHead title="Dashboards" primary={mayKeep && <Btn onClick={() => { copy.reset(); setName(''); setMaking(true); }}>New dashboard</Btn>} />
      {(error || (failed && !making)) && <div className="mb-4"><Notice kind="error">{error || failed}</Notice></div>}
      {!ready ? <div className="h-40 bg-white" aria-busy="true" /> : (
        <Table head={['Dashboard', { label: 'Who sees it', width: '160px' }, { label: 'Updated', width: '180px' }, { label: '', width: '120px' }]} empty={list.length || error ? null : <Empty>No dashboards yet{mayKeep && starters.length > 0 && ', start from a template below'}</Empty>}>
          {list.map(d => <tr key={d.id}>
            <Td className={cell}><Link href={`/p/${projectId}/dashboards/${d.id}`} className="text-[#0f62fe] hover:underline">{d.name}</Link><div className={small}>{facts(d)}</div></Td>
            <Td>{d.shared ? 'The team' : 'Only you'}</Td><Td>{fmtTime(d.updatedAt)}</Td>
            <Td className="!px-1">{mayKeep && <Btn kind="ghost" className="!h-8" aria-label={`Duplicate ${d.name}`} disabled={copy.isPending} onClick={() => copy.mutate({ d, name: `${d.name} (copy)` })}>Duplicate</Btn>}</Td>
          </tr>)}
        </Table>)}
      {starters.length > 0 && <>
        <h2 className="text-[16px] text-[#161616] mt-6 mb-2">Templates to start from</h2>
        <Table search={false} head={['Template', { label: '', width: '240px' }]}>
          {starters.map(d => <tr key={d.id}><Td className={cell}>{d.name}<div className={small}>{facts(d)}</div></Td>
            <Td className="!px-1">{d.source.kind === 'simulation' ? <span className="px-3.5 text-[13px] text-[#525252]">Opens on a simulation run</span> : mayKeep && <Btn kind="ghost" className="!h-8" aria-label={`Use ${d.name}`} disabled={copy.isPending} onClick={() => copy.mutate({ d, name: d.name })}>Use template</Btn>}</Td></tr>)}
        </Table></>}
      {making && (
        <Modal title="New dashboard" onClose={() => setMaking(false)} onSubmit={() => copy.mutate({ d: blankDashboard({ kind: kind as any }), name: name.trim() })} submitLabel={copy.isPending ? 'Making' : 'Make dashboard'} submitDisabled={!name.trim() || copy.isPending} error={failed}>
          <Input id="db-name" label="Name" value={name} onChange={setName} autoFocus />
          <div><label htmlFor="db-kind" className="block text-[12px] text-[#525252] mb-1.5">Shows</label><Dropdown id="db-kind" value={kind} onChange={setKind} options={SOURCES.filter(s => s.value !== 'simulation')} /></div>
        </Modal>)}
    </div>
  );
}
