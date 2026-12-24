'use client';
// Who signed off an imported product, for which results. The entry stands in the audit log and in the report.
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { Btn, Modal, TextArea, fmtTime } from '@/components/pipeline/ui';
import { Status } from '@/components/ui/frame';
import { api } from '@/lib/api';

export type Signed = { decision: 'accepted' | 'returned'; note: string | null; by: string; at: string; current: boolean };
type Decision = Signed['decision'];

export function SignOff({ topicId, last, can }: { topicId: string; last?: Signed | null; can?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[14px]">
      {!last ? <Status tone="draft">Not signed off</Status> : !last.current ? <Status tone="attn">The results changed since the sign-off</Status> : last.decision === 'accepted' ? <Status tone="pass">Accepted</Status> : <Status tone="fail">Returned</Status>}
      {last && <span className="text-[#525252]">{last.by} · {fmtTime(last.at)}</span>}
      {last?.note && <span className="min-w-0 break-words text-[#161616]">{last.note}</span>}
      {can && <Btn kind="ghost" onClick={() => setOpen(true)}>Sign off</Btn>}
      {open && <SignOffDialog topicId={topicId} onClose={() => setOpen(false)} />}
    </div>
  );
}

function SignOffDialog({ topicId, onClose }: { topicId: string; onClose: () => void }) {
  const qc = useQueryClient(); const [decision, setDecision] = useState<Decision | ''>(''); const [note, setNote] = useState('');
  const send = useMutation({ mutationFn: () => api.post(`/migrate/topics/${topicId}/signoff`, { decision, note: note.trim() || undefined }), onSuccess: () => { qc.invalidateQueries({ queryKey: ['migrate-project'] }); onClose(); }, meta: { silent: true } });
  return (
    <Modal title="Sign off the import" onClose={onClose} onSubmit={() => send.mutate()} submitLabel="Sign off" submitDisabled={!decision || (decision === 'returned' && !note.trim()) || send.isPending} error={send.error ? String((send.error as any).message || send.error) : null}>
      <div className="space-y-4">
        <Dropdown label="Decision" value={decision} placeholder="Decision" options={[{ value: 'accepted', label: 'Accepted' }, { value: 'returned', label: 'Returned' }]} onChange={v => setDecision(v as Decision)} />
        <TextArea label={decision === 'returned' ? 'What has to change' : 'Note'} id="signoff-note" rows={4} mono={false} value={note} onChange={setNote} />
      </div>
    </Modal>
  );
}
