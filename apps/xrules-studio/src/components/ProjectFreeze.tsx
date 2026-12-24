'use client';
// A freeze of the project: from one day to another its rules, products, reasons, lists, settings and limits stay as they are
// (services/freeze.ts). The line that says so, on the project settings and the list of products, and the dialog that sets it.
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { dayWord } from '@/lib/when-words';
import { Btn, Input, Modal, Notice } from '@/components/pipeline/ui';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { readDay } from '@/components/rule/lineDates';

type Named = { userId: string; why: string; name?: string | null };
export type Freeze = { from: string; to: string; reason: string; exceptions: Named[]; setBy: string | null; setAt: string; active: boolean };
const keyOf = (projectId: string) => ['project-freeze', projectId];
/** The freeze there is, also one that is still to come; null when there is none or while it is read. */
export function useFreeze(projectId: string): Freeze | null {
  const { data } = useQuery({ queryKey: keyOf(projectId), queryFn: () => api.get<Freeze | null>(`/projects/${projectId}/freeze`) });
  return data ?? null;
}

/** Rules are frozen, until when, why, by whom, and who may change them all the same. Nothing when they are not. */
export function FreezeLine({ projectId, mayEnd }: { projectId: string; mayEnd?: boolean }) {
  const f = useFreeze(projectId); const qc = useQueryClient();
  const end = useMutation({ mutationFn: () => api.del(`/projects/${projectId}/freeze`), onSettled: () => qc.invalidateQueries({ queryKey: keyOf(projectId) }) });
  if (!f) return null;
  const days = f.from === f.to ? `on ${dayWord(f.to)}` : `from ${dayWord(f.from)} to ${dayWord(f.to)}`; const by = f.setBy ? `Set by ${f.setBy}. ` : '';
  return (
    <div className="mb-4"><Notice kind="warning">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 break-words"><span className="font-semibold">Rules {f.active ? 'are' : 'will be'} frozen {days}</span>: {f.reason}
          <div className="text-[13px] text-[#525252]">{by}{f.exceptions.length > 0 && `May change them: ${f.exceptions.map(x => `${x.name || 'someone who left'} (${x.why})`).join(', ')}`}</div>
          {end.error && <div className="text-[13px] text-[#da1e28]">{(end.error as Error).message}</div>}</div>
        {mayEnd && <Btn kind="tertiary" disabled={end.isPending} onClick={() => end.mutate()}>{f.active ? 'End freeze' : 'Cancel freeze'}</Btn>}
      </div>
    </Notice></div>
  );
}

/** First and last day, the reason, and the people who may change rules all the same, each with a why. */
export function FreezeForm({ projectId, freeze, people, onClose }: { projectId: string; freeze: Freeze | null; people: any[]; onClose: () => void }) {
  const qc = useQueryClient(); const [err, setErr] = useState<string | null>(null);
  const [from, setFrom] = useState(freeze?.from ?? ''); const [to, setTo] = useState(freeze?.to ?? ''); const [reason, setReason] = useState(freeze?.reason ?? '');
  const [named, setNamed] = useState<Named[]>(freeze?.exceptions ?? []); const put = (i: number, x: Partial<Named>) => setNamed(named.map((n, j) => (j === i ? { ...n, ...x } : n)));
  const save = useMutation({
    mutationFn: () => api.put(`/projects/${projectId}/freeze`, { from: readDay(from) ?? from, to: readDay(to) ?? to, reason: reason.trim(), exceptions: named.map(x => ({ userId: x.userId, why: x.why.trim() })) }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: keyOf(projectId) }); onClose(); }, onError: (e: Error) => setErr(e.message) });
  // only who may change rules here can be named; nobody twice
  const able = people.filter(p => p.effectiveRole === 'ADMIN' || p.effectiveRole === 'EDITOR').map(p => ({ value: String(p.userId), label: String(p.name || p.email) }));
  const free = (own: string) => able.filter(o => o.value === own || !named.some(n => n.userId === o.value));
  return (
    <Modal title={freeze ? 'Change the freeze' : 'Freeze rules'} submitLabel={freeze ? 'Save' : 'Freeze'} onClose={onClose} error={err}
      submitDisabled={!from || !to || !reason.trim() || named.some(x => !x.userId || !x.why.trim()) || save.isPending} onSubmit={() => { setErr(null); save.mutate(); }}>
      <div className="grid grid-cols-2 gap-4"><Input id="fz-from" label="First day" placeholder="2026-12-28" value={from} onChange={setFrom} /><Input id="fz-to" label="Last day" placeholder="2027-01-05" value={to} onChange={setTo} /></div>
      <Input id="fz-reason" label="Reason" value={reason} onChange={setReason} />
      <fieldset><legend className="text-[12px] text-[#525252] mb-1.5">Who may change rules all the same</legend>
        <div className="space-y-3">{named.map((x, i) => (
          <div key={i} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-end gap-2">
            <Dropdown id={`fz-who-${i}`} label="Person" placeholder="Person" value={x.userId} options={free(x.userId)} onChange={userId => put(i, { userId })} />
            <Input id={`fz-why-${i}`} label="Why" value={x.why} onChange={(why: string) => put(i, { why })} />
            <Btn kind="ghost" type="button" onClick={() => setNamed(named.filter((_, j) => j !== i))}>Remove</Btn>
          </div>))}
          <Btn kind="tertiary" type="button" disabled={named.length >= able.length} onClick={() => setNamed([...named, { userId: '', why: '' }])}>Add person</Btn></div></fieldset>
    </Modal>
  );
}
