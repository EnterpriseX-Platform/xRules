'use client';
import { useParams } from 'next/navigation';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { GitBranch, Plus } from 'lucide-react';
import { PageContent, PageHeader } from '@/components/layout/AppShell';
import { useCan } from '@/lib/perms';
import { environmentsApi, releasesApi } from '@/lib/api';
import { tenantApi } from '@/lib/api';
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

  const canAdd = useCan({ projectId })('release', 'release');
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [pin, setPin] = useState<{ env: any; releaseId: string } | null>(null);
  const add = useMutation({ meta: { silent: true }, mutationFn: (n: string) => environmentsApi.create({ projectId, name: n.trim() }),
    onSuccess: () => { setAdding(false); setName(''); qc.invalidateQueries({ queryKey: ['environments', projectId] }); } });
  const change = useMutation({ meta: { silent: true }, mutationFn: () => environmentsApi.pin(pin!.env.id, pin!.releaseId), onSuccess: () => { setPin(null); qc.invalidateQueries({ queryKey: ['environments', projectId] }); } });
  // the usual lanes not made yet, one click each
  const { data: tenantT } = useQuery({ queryKey: ['tenant'], queryFn: tenantApi.current, staleTime: 60_000 });
  // the stages of the promotion path (configuration), not a fixed list
  const lanes = ((((tenantT as any)?.promotionPathByProject?.[projectId] || (tenantT as any)?.promotionPath || []) as any[]).map((x: any) => String(x.name))).filter(l => !(envs as any[]).some(e => String(e.name).toUpperCase() === l));

  return (
    <PageContent>
      <PageHeader
        title="Environments"
        stats={isLoading ? [] : [{ label: 'Environments', value: envs.length }]}
        actions={canAdd ? (
          <button className="btn-primary" onClick={() => { setAdding(true); add.reset(); }}>
            <Plus className="h-3.5 w-3.5" />
            New environment
          </button>
        ) : undefined}
      />
      {adding && (
        <Modal title="New environment" onClose={() => setAdding(false)} onSubmit={() => add.mutate(name)} submitLabel={add.isPending ? 'Adding…' : 'Add'} submitDisabled={!name.trim() || add.isPending} error={add.error ? String((add.error as any).message) : null}>
          <Input id="env-name" label="Name" value={name} onChange={setName} placeholder="UAT" />
          {lanes.length > 0 && <div className="mt-3 flex gap-2">{lanes.map(l => <button key={l} type="button" className="h-8 px-3 border border-[#8d8d8d] text-[14px] hover:bg-[#e8e8e8]" onClick={() => setName(l)}>{l}</button>)}</div>}
        </Modal>
      )}
      {pin && <Modal title={`Change the release of ${pin.env.name}`} danger={/^prod/i.test(pin.env.slug || pin.env.name)} onClose={() => setPin(null)}
        onSubmit={() => change.mutate()} submitLabel="Change release" submitDisabled={change.isPending} error={change.error ? String((change.error as any).message) : null}>
        <p>{pin.env.name} runs {(releases as any[]).find((r: any) => r.id === pin.releaseId)?.name || 'no release'} instead of {pin.env.release?.name || 'no release'}.</p>
      </Modal>}
      {isLoading ? <div /> :
       envs.length === 0 ? (
         <div className="card p-12 text-center">
           <div className="text-[14px] text-[#525252]">{canAdd ? 'No environments yet' : 'No environments yet. People with the release right add them.'}</div>
           {canAdd && <button className="btn-primary mt-4 mx-auto" onClick={() => { setAdding(true); add.reset(); }}>New environment</button>}
         </div>
       ) : (
         <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
           {envs.map((e: any) => (
             <div key={e.id} className="card p-4">
               <div className="flex items-center justify-between mb-3">
                 <div className="text-lg font-bold">{e.name}</div>
                 <GitBranch className="h-5 w-5 text-subtle" />
               </div>
               <div className="text-[12px] text-[#525252] mb-1.5">Pinned release</div>
               <Select className="w-full" disabled={!canAdd} aria-label={`Pinned release of ${e.name}`} value={e.releaseId || ''} onChange={ev => { change.reset(); setPin({ env: e, releaseId: ev.target.value }); }}>
                 <option value="">None</option>
                 {releases.map((r: any) => <option key={r.id} value={r.id}>{r.name}</option>)}
               </Select>
             </div>
           ))}
         </div>
       )}
    </PageContent>
  );
}
