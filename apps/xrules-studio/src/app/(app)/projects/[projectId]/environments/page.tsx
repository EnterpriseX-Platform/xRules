'use client';
import { useParams } from 'next/navigation';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { GitBranch, Plus } from 'lucide-react';
import { PageContent, PageHeader } from '@/components/layout/AppShell';
import { Pill } from '@/components/ui/Pill';
import { environmentsApi, releasesApi } from '@/lib/api';
import { Select } from '@/components/ui/Select';
import { Modal, Input } from '@/components/pipeline/ui';

export default function EnvironmentsPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const qc = useQueryClient();
  const { data: envs = [], isLoading } = useQuery({
    queryKey: ['environments', projectId],
    queryFn: () => environmentsApi.list(projectId),
  });
  const { data: releases = [] } = useQuery({
    queryKey: ['releases', projectId],
    queryFn: () => releasesApi.list(projectId),
  });

  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const add = useMutation({ meta: { silent: true }, mutationFn: (n: string) => environmentsApi.create({ projectId, name: n.trim() }),
    onSuccess: () => { setAdding(false); setName(''); qc.invalidateQueries({ queryKey: ['environments', projectId] }); } });
  // the usual lanes not made yet, one click each
  const lanes = ['QA', 'UAT', 'PROD'].filter(l => !(envs as any[]).some(e => String(e.name).toUpperCase() === l));

  return (
    <PageContent>
      <PageHeader
        title="Environments"
        stats={isLoading ? [] : [{ label: 'Envs', value: envs.length }]}
        actions={
          <button className="btn-primary" onClick={() => { setAdding(true); add.reset(); }}>
            <Plus className="h-3.5 w-3.5" />
            New Environment
          </button>
        }
      />
      {adding && (
        <Modal title="New environment" onClose={() => setAdding(false)} onSubmit={() => add.mutate(name)} submitLabel={add.isPending ? 'Adding…' : 'Add'} submitDisabled={!name.trim() || add.isPending} error={add.error ? String((add.error as any).message) : null}>
          <Input id="env-name" label="Name" value={name} onChange={setName} placeholder="UAT" />
          {lanes.length > 0 && <div className="mt-3 flex gap-2">{lanes.map(l => <button key={l} type="button" className="h-8 px-3 border border-[#8d8d8d] text-[14px] hover:bg-[#e8e8e8]" onClick={() => setName(l)}>{l}</button>)}</div>}
        </Modal>
      )}
      {isLoading ? <div /> :
       envs.length === 0 ? (
         <div className="card p-12 text-center">
           <GitBranch className="h-10 w-10 mx-auto text-subtle/40 mb-2" />
           <div className="text-sm text-subtle">No environments yet</div>
         </div>
       ) : (
         <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
           {envs.map((e: any) => (
             <div key={e.id} className="card p-4">
               <div className="flex items-center justify-between mb-3">
                 <div>
                   <div className="font-mono text-xs uppercase tracking-label text-subtle">{e.slug}</div>
                   <div className="text-lg font-bold">{e.name}</div>
                 </div>
                 <GitBranch className="h-5 w-5 text-subtle" />
               </div>
               <div className="text-xs space-y-1.5">
                 <div className="flex items-center justify-between">
                   <span className="text-subtle">Pinned release</span>
                   {e.release ? <Pill tone="ok">{e.release.name}</Pill> : <Pill tone="subtle">none</Pill>}
                 </div>
                 <Select
                   className="input w-full mt-2 text-xs"
                   value={e.releaseId || ''}
                   onChange={async (ev) => {
                     await environmentsApi.pin(e.id, ev.target.value);
                     qc.invalidateQueries({ queryKey: ['environments', projectId] });
                   }}
                 >
                   <option value="">— select release —</option>
                   {releases.map((r: any) => <option key={r.id} value={r.id}>{r.name}</option>)}
                 </Select>
               </div>
             </div>
           ))}
         </div>
       )}
    </PageContent>
  );
}
