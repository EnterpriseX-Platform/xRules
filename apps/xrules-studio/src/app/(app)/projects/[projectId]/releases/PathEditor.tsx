'use client';
// The promotion path: the stages a release goes through, in order, with the rules of each; for every project or this one.
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { Modal, TableBox } from '@/components/pipeline/ui';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { Tick } from '@/components/settings/Tick';
import { firstPath, gateOf, gateToSend, type Env, type Gate3, type Stage } from '@/lib/release-moves';

const GATES: { value: Gate3; label: string }[] = [{ value: 'none', label: 'No checks' }, { value: 'tests', label: 'Test cases' }, { value: 'all', label: 'All checks' }];
export function PathEditor({ projectId, own, stages: now, envs, onClose }: { projectId: string; /** this project has a path of its own */ own: boolean; stages: Stage[]; /** the environments of this project: a new path starts from them */ envs: Env[]; onClose: () => void }) {
  const qc = useQueryClient();
  const [scope, setScope] = useState<'tenant' | 'project'>(own || !now.length ? 'project' : 'tenant');
  const [stages, setStages] = useState<Stage[]>(() => (now.length ? now.map(x => ({ ...x, gate: gateOf(x) })) : firstPath(envs)));
  const save = useMutation({ meta: { silent: true }, mutationFn: () => api.put('/tenant/promotion-path', { stages: stages.map(gateToSend), ...(scope === 'project' ? { projectId } : {}) }), onSuccess: () => { onClose(); qc.invalidateQueries({ queryKey: ['tenant'] }); } });
  const inp = 'w-full h-8 px-2 bg-[#f4f4f4] border-b border-[#8d8d8d] outline-none focus:outline focus:outline-2 focus:outline-[#0f62fe]';
  return (
    <Modal title="Promotion path" wide="xl" onClose={onClose} onSubmit={() => save.mutate()} submitLabel={save.isPending ? 'Saving' : 'Save path'} submitDisabled={save.isPending || !stages.some(x => String(x.name || '').trim())} error={save.error ? String((save.error as any).message) : null}>
      <div className="mb-3 w-[260px]"><div className="text-[12px] text-[#525252] mb-1.5">Applies to</div><Dropdown value={scope} onChange={v => setScope(v as 'tenant' | 'project')} options={[{ value: 'tenant', label: 'Every project' }, { value: 'project', label: 'This project only' }]} /></div>
      <TableBox label="Stages"><table className="w-full min-w-[960px] text-[14px] table-fixed">
        <thead><tr className=" text-left"><th className="w-10 px-2">#</th><th className="h-10 px-2 font-semibold">Stage</th><th className="px-2 font-semibold w-[160px]">Checks before</th><th className="px-2 font-semibold w-[100px]">Approval</th><th className="px-2 font-semibold">Who may promote</th><th className="px-2 font-semibold w-[220px]">Freeze dates</th><th className="w-[140px]" /></tr></thead>
        <tbody>{stages.map((st, i) => { const set = (p: Partial<Stage>) => setStages(stages.map((x, j) => (j === i ? { ...x, ...p } : x)));
          const move = (d: number) => { const a = [...stages]; const [x] = a.splice(i, 1); a.splice(i + d, 0, x); setStages(a); };
          return <tr key={i} className="border-t border-[#e0e0e0]">
            <td className="px-2 tabular-nums">{i + 1}</td>
            <td className="px-2 py-1"><input aria-label={`Stage ${i + 1} name`} className={inp} value={st.name || ''} onChange={e => set({ name: e.target.value })} /></td>
            <td className="px-2 py-1"><Dropdown id={`path-gate-${i}`} value={gateOf(st)} onChange={v => set({ gate: v as Gate3 })} options={GATES} /></td>
            <td className="px-2 py-1"><Tick label={`Somebody else approves a move to ${st.name || `stage ${i + 1}`}`} checked={!!st.approval} onChange={() => set({ approval: !st.approval })} /></td>
            <td className="px-2 py-1"><input aria-label={`Stage ${i + 1} promoters`} placeholder="Everyone who releases" className={inp} value={st.promoters || ''} onChange={e => set({ promoters: e.target.value })} /></td>
            <td className="px-2 py-1"><input aria-label={`Stage ${i + 1} freeze`} placeholder="2026-12-24, 2026-12-31" className={inp} value={st.freeze || ''} onChange={e => set({ freeze: e.target.value })} /></td>
            <td className="px-1 whitespace-nowrap"><button type="button" aria-label={`Move stage ${i + 1} up`} disabled={!i} className="h-8 px-2 disabled:opacity-30 hover:bg-[#e8e8e8]" onClick={() => move(-1)}>↑</button><button type="button" aria-label={`Move stage ${i + 1} down`} disabled={i === stages.length - 1} className="h-8 px-2 disabled:opacity-30 hover:bg-[#e8e8e8]" onClick={() => move(1)}>↓</button><button type="button" aria-label={`Remove stage ${i + 1}`} className="h-8 px-2 text-[#da1e28] hover:bg-[#fff1f1]" onClick={() => setStages(stages.filter((_, j) => j !== i))}>Remove</button></td>
          </tr>; })}</tbody>
      </table></TableBox>
      <button type="button" className="mt-2 h-8 px-3 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => setStages([...stages, { name: '', gate: 'tests' }])}>Add stage</button>
    </Modal>
  );
}
