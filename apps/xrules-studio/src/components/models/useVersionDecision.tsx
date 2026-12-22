'use client';
// Sign off, approve or send back a waiting version (a scorecard's, an adaptive model's snapshot) on its own page.
// Which button shows comes from what the server would allow this person (lib/version-step).
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { Btn, Modal, TextArea } from '@/components/pipeline/ui';
import { usePerms } from '@/lib/perms';
import { useAuth } from '@/lib/store';
import { versionStep, Waiting } from '@/lib/version-step';

/** `url` takes { decision, note }. Returns the main button, Send back, why there is no button, and the dialog to draw. */
export function useVersionDecision({ v, name, url, mayValidate, onDone }: { v?: (Waiting & { version: number }) | null; name: string; url: string; mayValidate: boolean; onDone: () => void }) {
  const qc = useQueryClient(); const perms = usePerms(); const me = useAuth(s => s.user?.id);
  const reviewId = v?.review?.id;
  const { data: gate } = useQuery({ queryKey: ['review-gate', reviewId], enabled: !!reviewId, queryFn: () => api.get<any>(`/platform/reviews/${reviewId}/gate`) });
  const [asking, setAsking] = useState<'approve' | 'reject' | null>(null); const [note, setNote] = useState('');
  const decide = useMutation({ meta: { silent: true }, mutationFn: () => api.post(url, { decision: asking, note: note.trim() || undefined }),
    onSuccess: () => { setAsking(null); setNote(''); qc.invalidateQueries({ queryKey: ['review-gate'] }); qc.invalidateQueries({ queryKey: ['reviews'] }); onDone(); } });
  const step = v ? versionStep(v, { mayValidate, gate, me, everything: perms.everything }) : { act: null, why: '' };
  const verb = step.act === 'signoff' ? 'Sign off' : 'Approve'; const what = v ? `version ${v.version}` : '';
  const ask = (d: 'approve' | 'reject') => { decide.reset(); setAsking(d); };
  return {
    why: step.why,
    primary: step.act ? <Btn onClick={() => ask('approve')}>{verb} {what}</Btn> : null,
    sendBack: step.act ? <Btn kind="tertiary" onClick={() => ask('reject')}>Send back</Btn> : null,
    dialog: asking && v ? <Modal title={`${asking === 'approve' ? verb : 'Send back'} ${name} ${what}`} onClose={() => setAsking(null)} onSubmit={() => decide.mutate()} submitLabel={asking === 'approve' ? verb : 'Send back'}
      submitDisabled={decide.isPending || (asking === 'reject' && !note.trim())} error={decide.error ? String((decide.error as any).message || decide.error) : null}>
      <TextArea id="version-note" label={asking === 'approve' ? 'Comment (optional)' : 'Reason'} value={note} onChange={setNote} rows={3} mono={false} />
    </Modal> : null,
  };
}
