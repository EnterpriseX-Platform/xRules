'use client';
// The thresholds the go-live checks are held against: only those this person's team owns, as the server decides (limits[].mine).
import { useState } from 'react';
import { Btn, Notice, Table, Td } from '@/components/pipeline/ui';
import { changedLimits, limitText, type GateLimit } from '@/lib/gate-view';

export function Thresholds({ limits, busy, error, onSave }: { limits: GateLimit[]; busy?: boolean; error?: string; onSave: (values: Record<string, unknown>, done: () => void) => void }) {
  const [text, setText] = useState<Record<string, string>>({});
  const mine = limits.filter(l => l.mine); const { values, wrong } = changedLimits(mine, text); const touched = Object.keys(values).length > 0;
  return (
    <form className="space-y-4" onSubmit={e => { e.preventDefault(); if (touched && !wrong.length && !busy) onSave(values, () => setText({})); }}>
      <Table search={false} head={['Check', { label: 'Value', width: '128px' }, { label: 'Unit', width: '72px' }]}>
        {mine.map(l => { const id = `gl-limit-${l.key}`; const bad = wrong.includes(l.key); return (
          <tr key={l.key}>
            <Td className="!whitespace-normal py-2 leading-5"><label htmlFor={id}>{l.name}<span className="block text-[13px] text-[#525252]">{l.suite}</span></label></Td>
            {/* emptied = the standard value again, which the empty box shows */}
            <Td className="!px-1"><input id={id} className="input w-full tabular-nums" inputMode={l.kind === 'number' ? 'decimal' : undefined} aria-invalid={bad || undefined} value={text[l.key] ?? limitText(l, l.value ?? l.standard)} placeholder={limitText(l, l.standard)} onChange={e => setText({ ...text, [l.key]: e.target.value })} /></Td>
            <Td className="text-[#525252]">{l.unit || '—'}</Td>
          </tr>); })}
      </Table>
      {wrong.length > 0 && <Notice kind="error">{mine.filter(l => wrong.includes(l.key)).map(l => `${l.name}: ${l.max != null ? `a number from 0 to ${limitText(l, l.max)}` : 'a number, 0 or more'}`).join('. ')}</Notice>}
      {error && <Notice kind="error">{error}</Notice>}
      <div className="flex gap-2"><Btn type="submit" kind="tertiary" disabled={busy || !touched || wrong.length > 0}>{busy ? 'Saving' : 'Save'}</Btn>{Object.keys(text).length > 0 && <Btn type="button" kind="ghost" onClick={() => setText({})}>Cancel</Btn>}</div>
    </form>
  );
}
