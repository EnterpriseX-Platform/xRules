'use client';
import { Btn, Modal, PageHead, Table, Td, fmtTime } from '@/components/pipeline/ui';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { healthOf } from '@/components/model/Health';
import { Empty, OverflowMenu, Status, type Tone } from '@/components/ui/frame';
import { stateWord } from '@/components/ui/Pill';
import { useListRemove } from '@/lib/listRemove';
import { useCan } from '@/lib/perms';

/** Adaptive models and offer sets are kept as models too; each has its own page. */
const OWN: Record<string, { type: string; path: string }> = { adaptive: { type: 'Adaptive model', path: 'adaptive' }, nbo: { type: 'Offer set', path: 'offers' } };
const ownOf = (m: any) => OWN[String(m.config?.kind || '')];
const liveOf = (m: any): string | null => (m.health?.live ? String(m.health.version) : !ownOf(m) && String(m.status).toLowerCase() === 'active' && m.version ? String(m.version) : null);
const stateOf = (m: any): { tone: Tone; words: string } => (liveOf(m) ? { tone: 'pass', words: 'Live' } : m.config?.kind === 'nbo' ? { tone: 'draft', words: stateWord(m.status) } : { tone: 'draft', words: m.health ? 'Ready, not live' : 'Not live' });

export default function ModelsPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const qc = useQueryClient(); const router = useRouter();
  const mayEdit = useCan({ projectId })('models');
  const [showCreate, setShowCreate] = useState(false);

  const { data: rows = [], isSuccess } = useQuery({
    meta: { page: true },
    queryKey: ['models', projectId],
    queryFn: () => api.get<any[]>(`/models?project_id=${projectId}`),
  });

  const remove = useListRemove<any>({ queryKey: ['models', projectId], noun: 'model', name: r => `"${r.name}"`, remove: r => api.del(`/models/${r.id}`) });

  return (
    <div className="page-pad">
      <PageHead title="Models" primary={mayEdit && <Btn onClick={() => setShowCreate(true)}>Register model</Btn>} />
      <Table head={['Name', { label: 'Live version', width: '130px' }, { label: 'State', width: '180px' }, 'Quality', ...(mayEdit ? [{ label: '', width: '52px' }] : [])]}
        empty={isSuccess && !rows.length ? <Empty>No models yet</Empty> : null}>
        {rows.map((m: any) => { const own = ownOf(m), href = own ? `/p/${projectId}/${own.path}?id=${m.id}` : `/p/${projectId}/models/${m.id}`; const v = liveOf(m), state = stateOf(m);
          return (
            <tr key={m.id} className="cursor-pointer" onClick={() => router.push(href)}>
              <Td className="!whitespace-normal py-1.5"><Link href={href} onClick={e => e.stopPropagation()} className="text-[#0f62fe] hover:underline">{m.name}</Link>
                <div className="text-[12px] leading-4 text-[#6f6f6f]">{own?.type || String(m.type || '').toUpperCase()} · changed {fmtTime(m.updatedAt)}</div></Td>
              <Td>{v ? `v${v}` : '—'}</Td>
              <Td><Status tone={state.tone}>{state.words}</Status></Td>
              <Td className="!whitespace-normal">{!own && m.health ? healthOf(m.health).text : '—'}</Td>
              {mayEdit && <Td className="!px-2"><OverflowMenu small label={`More actions for ${m.name}`} items={[{ label: 'Remove', danger: true, onClick: () => remove.request(m) }]} /></Td>}
            </tr>); })}
      </Table>
      {showCreate && (
        <CreateModelDialog
          projectId={projectId}
          onClose={() => setShowCreate(false)}
          onCreated={m => { qc.invalidateQueries({ queryKey: ['models', projectId] }); if (m?.id) router.push(`/p/${projectId}/models/${m.id}`); }}
        />
      )}
      {remove.confirm}
    </div>
  );
}

function CreateModelDialog({ projectId, onClose, onCreated }: { projectId: string; onClose: () => void; onCreated: (m: any) => void }) {
  const [name, setName] = useState('');
  const [type, setType] = useState('ML');
  const [version, setVersion] = useState('');
  const [error, setError] = useState<string | null>(null);

  const mut = useMutation({
    mutationFn: () => {
      return api.post<any>('/models', { projectId, name, type, version: version.trim() || '1.0.0', config: {} });
    },
    onSuccess: m => { onClose(); onCreated(m); },
    onError: (e: any) => setError(e.message),
  });

  return (
    <Modal title="Register model" onClose={onClose} onSubmit={() => mut.mutate()} submitLabel={mut.isPending ? 'Registering' : 'Register model'} submitDisabled={!name.trim() || mut.isPending} error={error}>
      <div>
        <label htmlFor="nm-name" className="label-section block mb-1.5">Name</label>
        <input id="nm-name" required className="input w-full" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
      </div>
      <div>
        <label className="label-section block mb-1.5">Type</label>
        <Dropdown label="Type" value={type} onChange={setType} options={[{ value: 'ML', label: 'ML', hint: 'trained in xRules' }, { value: 'PMML', label: 'PMML', hint: 'imported on the next screen' }, { value: 'LLM', label: 'LLM', hint: 'prompt template' }]} />
      </div>
      <details>
        <summary className="h-8 flex items-center cursor-pointer text-[14px] text-[#0f62fe]">More options</summary>
        <div className="pt-2">
          <label htmlFor="nm-ver" className="label-section block mb-1.5">Version</label>
          <input id="nm-ver" className="input w-full font-mono" placeholder="1.0.0" value={version} onChange={(e) => setVersion(e.target.value)} />
        </div>
      </details>
    </Modal>
  );
}
