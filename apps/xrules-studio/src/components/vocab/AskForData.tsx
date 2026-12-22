'use client';
// "Ask IT for this data", opened where a name is missing: the same request as the Request data button, with the name
// filled in. The data is in the list right away, so the rule and its cases can use it with a sample value.
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { toastChanged } from '@/lib/listRemove';
import { Input, Modal } from '@/components/pipeline/ui';

/** The same offer beside a name that is kept as typed: there while the project's list of data does not hold it. */
export function AskIfUnknown({ projectId, topicId, ruleId, name, known, onDone }: { projectId: string; topicId?: string; ruleId?: string; name?: string; known: boolean; onDone: (path: string) => void }) {
  const [open, setOpen] = useState(false); const qc = useQueryClient();
  // no offer before the list is read: every name is unknown until then
  const offer = !!name?.trim() && !known && qc.getQueryData(['vocab', projectId]) !== undefined;
  return <>{offer && <button type="button" data-edit className="h-8 px-2 text-[14px] text-[#0f62fe] hover:underline" onClick={() => setOpen(true)}>Ask IT for this data</button>}
    {open && <AskForData projectId={projectId} topicId={topicId} ruleId={ruleId} name={name || ''} onDone={path => { setOpen(false); onDone(path); }} onClose={() => setOpen(false)} />}</>;
}

/** `onDone` gets the data path of what was asked for. */
export function AskForData({ projectId, topicId, ruleId, name, onDone, onClose }: { projectId: string; topicId?: string; ruleId?: string; name: string; onDone: (path: string, name: string) => void; onClose: () => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState({ term: name, note: '', sampleValue: '' }); const term = f.term.trim();
  const send = useMutation({ meta: { silent: true }, mutationFn: async () => {
    const path = term.toLowerCase().replace(new RegExp('[^\\p{L}\\p{N}]+', 'gu'), '_').replace(/^_|_$/g, '') || `field_${Date.now().toString(36)}`;
    await api.post('/platform/data-requests', { projectId, topicId, ruleId, ...f, term, path });
    // the request is with IT now: a list that cannot be added to must not send it a second time
    const made = await api.post<any>('/platform/vocabulary', { projectId, term, path, type: f.sampleValue && isNaN(Number(f.sampleValue.replace(/,/g, ''))) ? 'text' : 'number', description: 'Requested, not yet supplied' }).catch(() => null);
    return made?.path || path;
  }, onSuccess: async path => {
    await qc.invalidateQueries({ queryKey: ['vocab', projectId] }); qc.invalidateQueries({ queryKey: ['home'] }); qc.invalidateQueries({ queryKey: ['journey'] });
    toastChanged(`Asked IT for "${term}"`); onDone(path, term);
  } });
  return (
    <Modal title="Ask IT for this data" onClose={onClose} onSubmit={() => send.mutate()} submitLabel="Send request" submitDisabled={!term || send.isPending} error={send.error ? String((send.error as any).message) : null}>
      <Input id="ask-term" label="Data you need" value={f.term} onChange={(v: string) => setF({ ...f, term: v })} />
      <Input id="ask-note" label="Where it comes from or why (optional)" value={f.note} onChange={(v: string) => setF({ ...f, note: v })} placeholder="From the registry, per household" />
      <Input id="ask-sample" label="Sample value to test with" value={f.sampleValue} onChange={(v: string) => setF({ ...f, sampleValue: v })} placeholder="250,000" />
    </Modal>
  );
}
