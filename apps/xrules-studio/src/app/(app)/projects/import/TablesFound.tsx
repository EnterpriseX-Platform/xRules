'use client';
// What was read from a workbook, table by table: which columns are asked, which are given. A guess is said and can be put right
// before anything is made.
import { Dropdown } from '@/components/pipeline/Dropdown';
import { Table, Tag, Td } from '@/components/pipeline/ui';

export type Role = 'if' | 'then' | 'note' | 'skip';
export type TableRead = { key: string; name: string; sheet: string; at: number; lines: number; hitPolicy: string; columns: { title: string; path: string; role: Role; sure: boolean; sample: string }[] };
/** What a person said about the tables. null: not said, so the guess stays a guess. */
export type Told = Record<string, { roles?: (Role | null)[]; hitPolicy?: string }>;
const ROLES = [{ value: 'if', label: 'Condition' }, { value: 'then', label: 'Result' }, { value: 'note', label: 'Note' }, { value: 'skip', label: 'Left out' }];
const HIT = [{ value: 'FIRST', label: 'First line that matches' }, { value: 'COLLECT', label: 'Every line that matches' }];
/** The tables with a guess come first: those are the ones to look at. */
export const inOrder = (ts: TableRead[]) => [...ts].sort((a, b) => Number(b.columns.some(c => !c.sure)) - Number(a.columns.some(c => !c.sure)));
export const withRole = (told: Told, t: TableRead, i: number, role: Role): Told => ({ ...told, [t.key]: { ...told[t.key], roles: t.columns.map((_, k) => (k === i ? role : told[t.key]?.roles?.[k] ?? null)) } });

export function TablesFound({ tables, told, onTell, busy }: { tables: TableRead[]; told: Told; onTell: (t: Told) => void; busy?: boolean }) {
  return (
    <div className="space-y-6" aria-busy={busy}>
      {inOrder(tables).map(t => {
        const guessed = t.columns.some(c => !c.sure);
        return (
          <section key={t.key} aria-label={t.name}>
            <div className="flex flex-wrap items-end gap-x-4 gap-y-2 mb-2">
              <h3 className="m-0 text-[16px] text-[#161616]">{t.name}</h3>
              <span className="text-[13px] text-[#525252] pb-0.5">{t.lines} lines · sheet {t.sheet}, row {t.at}</span>
              {guessed && <Tag tone="orange">Conditions and results are guessed</Tag>}
              <span className="ml-auto w-60"><Dropdown label={`Lines of ${t.name}`} value={t.hitPolicy} options={HIT} disabled={busy} onChange={v => onTell({ ...told, [t.key]: { ...told[t.key], hitPolicy: v } })} /></span>
            </div>
            <Table search={false} head={['Column', { label: 'Used as', width: '180px' }, 'Values in the file', 'Data name']}>
              {t.columns.map((c, i) => c.title && (
                <tr key={i}><Td>{c.title}</Td>
                  <Td><Dropdown label={`${c.title} used as`} value={c.role} options={ROLES} disabled={busy} onChange={v => onTell(withRole(told, t, i, v as Role))} /></Td>
                  <Td className="max-w-[360px] truncate text-[#525252]">{c.sample || '—'}</Td><Td mono>{c.role === 'if' || c.role === 'then' ? c.path : '—'}</Td></tr>
              ))}
            </Table>
          </section>
        );
      })}
    </div>
  );
}
