'use client';
// The dates of a decision: which data field a product reads its decision date from, and the days a line of a table holds.
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { rulesApi } from '@/lib/api';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { Btn, Input, Modal } from '@/components/pipeline/ui';
import type { Term } from '@/lib/terms';
import { datesProblem, readDay, type Dated } from './lineDates';

const isDay = (t: Term) => !t.derived && !t.aggregate && !t.path.includes('[]') && ['date', 'text'].includes(String(t.type).toLowerCase());
/** The field of the request the decision date of a product is read from; none = the date of the product, else today. */
export function DecisionDateFrom({ terms, value, label, canWrite, onChange }: { terms: Term[]; value?: string | null; label: (path: string) => string; canWrite: boolean; onChange: (path: string) => void }) {
  const fields = terms.filter(isDay).map(t => ({ value: t.path, label: label(t.path) }));
  const options = [{ value: '', label: 'No field' }, ...fields, ...(value && !fields.some(f => f.value === value) ? [{ value, label: label(value) }] : [])];
  return (
    <div className="space-y-1"><label htmlFor="tp-day-field" className="block text-[12px] text-[#525252]">Decision date from</label>
      {canWrite ? <Dropdown id="tp-day-field" value={value || ''} options={options} onChange={v => { if (v !== (value || '')) onChange(v); }} /> : <div className="h-10 flex items-center text-[14px] text-[#161616]">{value ? label(value) : 'No field'}</div>}
    </div>
  );
}

/** The first and the last day a line holds; empty = open. */
export function LineDates({ n, line, onSave, onClose }: { n: number; line: Dated; onSave: (from: string, to: string) => void; onClose: () => void }) {
  const [from, setFrom] = useState(line.validFrom || ''); const [to, setTo] = useState(line.validTo || ''); const [err, setErr] = useState('');
  const save = () => { const wrong = datesProblem(from, to); if (wrong) { setErr(wrong); return; } onSave(readDay(from) || '', readDay(to) || ''); };
  return (
    <Modal title={`Dates of line ${n}`} onClose={onClose} onSubmit={save} error={err || null}>
      <Input id="ld-from" label="Valid from" placeholder="2026-01-31" value={from} onChange={(v: string) => { setFrom(v); setErr(''); }} />
      <Input id="ld-to" label="Valid until" placeholder="2026-12-31" value={to} onChange={(v: string) => { setTo(v); setErr(''); }} />
    </Modal>
  );
}

/** The first and the last day a rule holds: on any other day its product goes on without it. */
export function RuleDates({ rule }: { rule: any }) {
  const qc = useQueryClient(); const held: Dated = rule.definition || {};
  const [from, setFrom] = useState(held.validFrom || ''); const [to, setTo] = useState(held.validTo || '');
  const save = useMutation({ meta: { silent: true },
    mutationFn: async () => {
      const wrong = datesProblem(from, to); if (wrong) throw new Error(wrong);
      // the content as it is by now, with the days only changed. A day taken out is null: a rule from the library may have one there
      const now: any = await rulesApi.get(rule.id); return rulesApi.update(rule.id, { definition: { ...(now.definition || {}), validFrom: readDay(from) || null, validTo: readDay(to) || null } });
    },
    // the editor beside this holds the content from before
    onSuccess: async () => { setFrom(readDay(from) || ''); setTo(readDay(to) || ''); await qc.invalidateQueries({ queryKey: ['rule', rule.id] }); window.dispatchEvent(new CustomEvent('xrules:def-restored')); } });
  const dirty = from !== (held.validFrom || '') || to !== (held.validTo || '');
  return (
    <div>
      <div className="flex flex-wrap items-end gap-3">
        <Input id="rd-from" label="Valid from" placeholder="2026-01-31" value={from} onChange={(v: string) => { setFrom(v); save.reset(); }} />
        <Input id="rd-to" label="Valid until" placeholder="2026-12-31" value={to} onChange={(v: string) => { setTo(v); save.reset(); }} />
        <Btn data-edit disabled={!dirty || save.isPending} onClick={() => save.mutate()}>Save dates</Btn>
      </div>
      {save.error && <div role="alert" className="mt-2 text-[14px] text-[#da1e28]">{(save.error as Error).message}</div>}
    </div>
  );
}
