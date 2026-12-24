'use client';
// The words of the project beside the names of the other system. The suggestions come from how the names are written; a pair counts once
// the file was read with it.
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { Btn, Notice, Table, Tag, Td } from '@/components/pipeline/ui';
import { ValueCombo } from '@/components/rule/ValueCombo';
import { api } from '@/lib/api';
import { mapOf, rowsOf, samePairs, type As, type FieldMap, type Pair, type Word } from '@/lib/pairing';

export type LegacyField = { path: string; type: 'number' | 'text' };
const AS = [{ value: 'in', label: 'Input' }, { value: 'out', label: 'Answer' }];

export function Pairing({ projectId, fields, left, map, busy, onUse }: { projectId: string; fields: LegacyField[]; left?: number; map?: FieldMap; busy?: boolean; onUse: (map: FieldMap | null) => void }) {
  const { data, error } = useQuery({ queryKey: ['migrate-pairs', projectId, fields], queryFn: () => api.post<{ words: Word[]; pairs: Pair[] }>('/migrate/pairs', { projectId, fields }), meta: { silent: true } });
  const [told, setTold] = useState<Record<string, { legacy?: string; as?: As }>>({}); const tell = (key: string, x: { legacy?: string; as?: As }) => setTold(t => ({ ...t, [key]: { ...t[key], ...x } }));
  if (error) return <section className="mb-8"><Notice kind="error">{(error as any).message || 'Could not pair the fields'}</Notice></section>;
  if (!data?.words.length) return null;
  const rows = rowsOf(data.words, data.pairs, map).map(r => (told[r.key] ? { ...r, ...told[r.key], suggested: r.suggested && told[r.key].legacy === undefined } : r)); const next = mapOf(rows, map), names = fields.map(f => f.path);
  return (
    <section className="mb-8" aria-label="Fields" aria-busy={busy}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 mb-3">
        <h2 className="text-[20px] leading-7 m-0">{`Fields · ${rows.filter(r => r.legacy).length} of ${rows.length} paired`}</h2>
        {!!left && <span className="text-[13px] text-[#525252]">{`${left.toLocaleString()} more names in the file`}</span>}
        <span className="ml-auto"><Btn kind="tertiary" disabled={busy || samePairs(next, map)} onClick={() => onUse(next)}>Use these pairs</Btn></span>
      </div>
      <Table head={['Word', { label: 'Legacy name', width: '40%' }, { label: 'Used as', width: '180px' }]}>
        {rows.map(r => (
          <tr key={r.key}><Td className="max-w-[320px]"><div className="truncate" title={r.word}>{r.term}</div></Td>
            <Td><div className="flex items-center gap-3"><span className="flex-1 min-w-0"><ValueCombo block className="input w-full" value={r.legacy} values={names} placeholder="Not paired" ariaLabel={`Legacy name of ${r.term}`} onChange={v => tell(r.key, { legacy: v.trim() })} /></span>{r.suggested && <Tag tone="orange">Suggested</Tag>}</div></Td>
            <Td><Dropdown label={`${r.term} used as`} value={r.as} options={AS} disabled={busy} onChange={v => tell(r.key, { as: v as As })} /></Td></tr>
        ))}
      </Table>
    </section>
  );
}
