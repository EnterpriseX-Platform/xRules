'use client';
// A reason, a data field or a list that a product waiting for approval reads may be changed: other products read it too. Whoever
// changes it is told first which waiting products have to be sent for approval again; the server works out which (platform/sent-again).
import { useState } from 'react';
import { api } from '@/lib/api';
import { Modal } from '@/components/pipeline/ui';

type Row = { id?: string; removed?: boolean; [k: string]: any };
/** What the save is about to send, row by row; `import` for rows found by their code or name. */
export type Edit = { reasons?: Row[]; words?: Row[]; lists?: Row[]; values?: { path: string; value: string }[]; import?: boolean };

export const inWords = (names: string[]): string => (names.length < 2 ? names[0] || '' : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);
export const againText = (names: string[]): string => `${inWords(names)} ${names.length > 1 ? 'wait' : 'waits'} for approval and ${names.length > 1 ? 'use' : 'uses'} this. After the change ${names.length > 1 ? 'each of them' : 'it'} has to be sent for approval again.`;

/** ask(edit, go): goes on at once when no waiting product reads it, else after a yes. Nothing is refused: when the question gets no answer, the save goes on.
 *  One question at a time: whatever asks is off while `busy`, and what was selected is let go in `go`, so Cancel keeps it. */
export function useSentAgain(projectId: string) {
  const [asked, setAsked] = useState<{ names: string[]; label: string; go: () => void } | null>(null); const [busy, setBusy] = useState(false);
  const ask = async (edit: Edit, go: () => void, label = 'Save anyway') => {
    if (busy) return; setBusy(true);
    const hit = await api.post<{ id: string; name: string }[]>('/platform/sent-again', { projectId, ...edit }).catch(() => []); setBusy(false);
    if (Array.isArray(hit) && hit.length) setAsked({ names: hit.map(x => x.name), label, go }); else go();
  };
  const dialog = asked && <Modal title="A product waits for approval" onClose={() => setAsked(null)} submitLabel={asked.label} onSubmit={() => { const { go } = asked; setAsked(null); go(); }}>
    <p className="m-0">{againText(asked.names)}</p>
  </Modal>;
  return { ask, dialog, busy };
}
