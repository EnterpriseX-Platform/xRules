'use client';
// Decision traces, menu: the decisions of one product in the time and with the outcomes and reasons of the page as a data set, or chosen ones as test cases.
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { toastChanged } from '@/lib/listRemove';
import { casesSaid, productsIn, setSaid, type TraceRow } from '@/lib/save-decisions';
import { useSegments } from '@/lib/segments';
import { Tick } from '@/lib/tick';
import { Input, Modal, Table, Td } from '@/components/pipeline/ui';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { fmtSec } from './TimeRange';

export function SaveDecisions({ projectId, as, rows, from, to, outcomes, reasons, open, onClose }: {
  projectId: string; as: 'set' | 'cases'; /** the ones that can be saved (lib/save-decisions) */ rows: TraceRow[]; from: string; to: string; outcomes: string[]; reasons: string[]; /** the one open beside the list */ open?: string; onClose: () => void;
}) {
  const qc = useQueryClient(); const products = productsIn(rows); const first = rows.find(r => r.id === open);
  const [topicId, setTopicId] = useState(String(first?.about ?? products[0]?.value ?? ''));
  const [name, setName] = useState(''); const [size, setSize] = useState('5000'); const [pick, setPick] = useState('latest'); const [segment, setSegment] = useState(''); const { data: segments = [] } = useSegments(projectId, as === 'set');
  const [picked, setPicked] = useState<Set<string>>(() => new Set(first ? [first.id] : []));
  const its = rows.filter(r => r.about === topicId); const ids = its.filter(r => picked.has(r.id)).map(r => r.id); const set = as === 'set';
  const save = useMutation({
    meta: { silent: true },
    mutationFn: () => (set ? api.post<any>('/platform/explore/decisions/data-set', { topicId, name: name.trim(), from, to, outcomes, reasons, rows: size.replace(/[,\s]/g, ''), pick, segment: segment || undefined }) : api.post<any>('/platform/explore/decisions/cases', { topicId, ids })),
    onSuccess: (r: any) => {
      qc.invalidateQueries({ queryKey: set ? ['data-sets', projectId] : ['topic-tests', topicId] }); onClose();
      if (set) toastChanged(setSaid(r), { href: `/p/${projectId}/data-sets/${r.id}`, label: 'Open' }); else toastChanged(casesSaid(r), { href: `/p/${projectId}/topics/${topicId}?step=cases`, label: 'Open' });
    },
  });
  const fact = (k: string, v: string) => <div className="flex gap-3"><dt className="w-24 shrink-0 text-[#525252]">{k}</dt><dd className="m-0 min-w-0 break-words">{v}</dd></div>;
  return (
    <Modal title={set ? 'Save as data set' : 'Save as test cases'} wide={!set} onClose={onClose} onSubmit={() => save.mutate()} submitLabel={set || !ids.length ? 'Save' : `Save ${ids.length}`}
      submitDisabled={save.isPending || !topicId || (set ? !name.trim() : !ids.length)} error={save.error ? (save.error as Error).message : null}>
      <div><label htmlFor="sd-product" className="block text-[12px] text-[#525252] mb-1.5">Product</label><Dropdown id="sd-product" value={topicId} options={products} onChange={setTopicId} /></div>
      {set ? <>
        <Input id="sd-name" label="Name" value={name} onChange={setName} autoFocus />
        <dl className="m-0 space-y-1">{fact('Time', `${fmtSec(from)} to ${fmtSec(to)}`)}{fact('Outcome', outcomes.join(', ') || 'Any')}{fact('Reason', reasons.join(', ') || 'Any')}</dl>
        {segments.length > 0 && <div><label htmlFor="sd-segment" className="block text-[12px] text-[#525252] mb-1.5">Segment</label><Dropdown id="sd-segment" value={segment} options={[{ value: '', label: 'All decisions' }, ...segments.map(s => ({ value: s.id, label: s.name }))]} onChange={setSegment} /></div>}
        <div className="grid grid-cols-2 gap-4">
          <Input id="sd-rows" label="Most rows" value={size} onChange={setSize} />
          <div><label htmlFor="sd-pick" className="block text-[12px] text-[#525252] mb-1.5">Which</label><Dropdown id="sd-pick" value={pick} options={[{ value: 'latest', label: 'Latest' }, { value: 'random', label: 'Random' }]} onChange={setPick} /></div>
        </div>
      </> : <Table search={false} head={[{ label: '', width: '48px' }, 'Time', 'Outcome', 'Reason']}>
        {its.map(r => (
          <tr key={r.id}>
            <Td><Tick aria-label={`Select ${fmtSec(r.at)} ${r.outcome}`} checked={picked.has(r.id)} onSet={on => setPicked(s => { const next = new Set(s); if (on) next.add(r.id); else next.delete(r.id); return next; })} /></Td>
            <Td>{fmtSec(r.at)}</Td><Td>{r.outcome}</Td><Td className="max-w-[200px] truncate">{r.reason}</Td>
          </tr>))}
      </Table>}
    </Modal>
  );
}
