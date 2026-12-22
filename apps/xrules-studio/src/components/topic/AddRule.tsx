'use client';
// The one place where a rule is added to a product: its kind, its step and its name.
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, flowsApi, rulesApi } from '@/lib/api';
import { Input, Modal } from '@/components/pipeline/ui';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { FromLibrary } from './Library';

type Kind = 'DECISION_TABLE' | 'FORMULA' | 'STRATEGY' | 'SHARED';
/** What is chosen when the dialog opens: the step the menu was opened on, or the kind of the question. */
export type AddStart = { stageId?: string; kind?: Kind };

const NO_STEP = '-';
/** A strategy starts with its seven boxes, joined in order. */
function strategyGraph() {
  const steps: [string, string, any][] = [['in', 'input', { label: 'Request' }], ['items', 'items', { label: 'Requests', from: 'input.items' }], ['filter', 'screen', { label: 'Who qualifies' }],
    ['score', 'score', { label: 'Score', expression: '' }], ['rank', 'rank', { label: 'Rank', weights: [{ term: 'score', weight: 1 }] }], ['pick', 'pick', { label: 'Allocate', mode: 'budget', budget: 'budget', cost: '' }], ['out', 'output', { label: 'Result' }]];
  return { nodes: steps.map(([id, type, data], i) => ({ id, type, position: { x: 60 + (i % 4) * 300, y: 80 + Math.floor(i / 4) * 180 }, data: { kind: type, ...data } })),
    edges: steps.slice(1).map(([id], i) => ({ id: `e${i}`, source: steps[i][0], target: id })) };
}

export function AddRule({ projectId, topic, start, onClose }: { projectId: string; topic: any; start: AddStart; onClose: () => void }) {
  const qc = useQueryClient(); const router = useRouter();
  const steps = topic.shape === 'steps'; const stages: { id: string; name: string; items: string[] }[] = topic.stages || [];
  const [kind, setKind] = useState<Kind>(start.kind || 'DECISION_TABLE');
  const [stage, setStage] = useState(start.stageId || stages[0]?.id || NO_STEP);
  const [name, setName] = useState(''); const [shared, setShared] = useState(false);
  // made, but putting it in its step failed: pressing again must not make a second one
  const [made, setMade] = useState<{ id: string; name: string } | null>(null); const last = useRef(made);
  const stageId = steps && stage !== NO_STEP ? stage : undefined;
  // the name box takes the typing straight away
  useEffect(() => { const h = setTimeout(() => document.getElementById('ar-name')?.focus(), 60); return () => clearTimeout(h); }, []);
  const create = useMutation({ meta: { silent: true },
    mutationFn: async () => {
      if (kind === 'STRATEGY' && !made) return `/p/${projectId}/flows/${((await flowsApi.create({ name: name.trim(), projectId, kind: 'DECISION', topicId: topic.id, graph: strategyGraph() })) as any).id}`;
      const r: any = made || await rulesApi.create({ project_id: projectId, name: name.trim(), type: kind, topic_id: topic.id, ...(kind === 'FORMULA' && { definition: { lines: [] } }) } as any);
      last.current = made || { id: r.id, name: name.trim() };
      if (stageId) await api.post(`/platform/topics/${topic.id}/stages`, { stages: stages.map(s => { const items = s.items.filter(x => x !== r.id); return { ...s, items: s.id === stageId ? [...items, r.id] : items }; }) });
      return `/p/${projectId}/rules/${r.id}`;
    },
    // a rule that was made shows in the list, also when its step was not saved
    onError: () => { setMade(last.current); qc.invalidateQueries({ queryKey: ['topic', topic.id] }); },
    onSuccess: to => { qc.invalidateQueries({ queryKey: ['topic', topic.id] }); onClose(); router.push(to); },
  });
  if (shared) return <FromLibrary projectId={projectId} topicId={topic.id} stageId={stageId} onClose={onClose} />;
  const field = (id: string, label: string, el: React.ReactNode) => <div><label htmlFor={id} className="block text-[12px] text-[#525252] mb-1.5">{label}</label>{el}</div>;
  const ready = kind === 'SHARED' || !!name.trim();
  return (
    <Modal title="Add rule" onClose={onClose} onSubmit={() => (kind === 'SHARED' ? setShared(true) : create.mutate())} submitLabel={kind === 'SHARED' ? 'Choose shared rule' : create.isPending ? 'Adding' : !made ? 'Add rule' : stageId ? 'Put in the step' : 'Open rule'} submitDisabled={!ready || create.isPending} error={create.error ? String((create.error as any).message) : null}>
      {made && <div className="text-[14px] text-[#161616]">{made.name} is made. It is not in a step yet.</div>}
      {!made && kind !== 'SHARED' && <Input id="ar-name" label="Name" value={name} onChange={setName} />}
      {!made && field('ar-kind', 'Kind', <Dropdown id="ar-kind" value={kind} onChange={v => setKind(v as Kind)} options={[
        { value: 'DECISION_TABLE', label: 'Check and give reasons' }, { value: 'FORMULA', label: 'Work out a value' },
        // products by step hold no strategies
        ...(steps ? [] : [{ value: 'STRATEGY', label: 'Choose between requests' }]),
        { value: 'SHARED', label: 'Use a shared rule' }]} />)}
      {steps && field('ar-step', 'Step', <Dropdown id="ar-step" value={stage} onChange={setStage} options={[...stages.map((s, i) => ({ value: s.id, label: `${i + 1} · ${s.name}` })), { value: NO_STEP, label: 'Not in a step' }]} />)}
    </Modal>
  );
}
