// Segments of a project as the pages say them (backend platform/segments.ts): the conditions in words, and as they are typed.
import { useQuery } from '@tanstack/react-query';
import { api } from './api';

export interface SegRule { field: string; op: string; value?: any }
export interface Segment { id: string; name: string; rules: SegRule[]; updatedAt?: string }
/** The segments of a project; none for the pages of all projects. */
export const useSegments = (projectId?: string, on = true) => useQuery({ queryKey: ['segments', projectId], queryFn: () => api.get<Segment[]>(`/platform/segments?project_id=${projectId}`), enabled: on && !!projectId && !projectId.startsWith('_') });

/** takes: what stands beside the condition. */
export const OPS: { value: string; label: string; takes: 'one' | 'list' | 'two' | 'none' }[] = [
  { value: 'eq', label: 'is', takes: 'one' }, { value: 'ne', label: 'is not', takes: 'one' }, { value: 'in', label: 'is one of', takes: 'list' }, { value: 'notin', label: 'is none of', takes: 'list' },
  { value: 'gt', label: 'more than', takes: 'one' }, { value: 'gte', label: 'at least', takes: 'one' }, { value: 'lt', label: 'less than', takes: 'one' }, { value: 'lte', label: 'at most', takes: 'one' },
  { value: 'between', label: 'from … up to', takes: 'two' }, { value: 'filled', label: 'has a value', takes: 'none' }, { value: 'empty', label: 'is blank', takes: 'none' },
];
export const takes = (op: string) => OPS.find(o => o.value === op)?.takes ?? 'one';
const said = (v: any): string => (typeof v === 'boolean' ? (v ? 'yes' : 'no') : typeof v === 'number' ? v.toLocaleString('en-US', { maximumFractionDigits: 6 }) : String(v ?? ''));
/** "age at least 20 and tier is one of Gold, Black" */
export function conditionWords(rules: SegRule[], label: (field: string) => string = f => f): string {
  return rules.map(r => {
    const v = r.value, words = OPS.find(o => o.value === r.op)?.label ?? r.op, all: any[] = Array.isArray(v) ? v : [v];
    if (r.op === 'between') return `${label(r.field)} from ${said(all[0])} up to ${said(all[1])}`;
    return [label(r.field), words, takes(r.op) === 'none' ? '' : all.slice(0, 5).map(said).join(', ') + (all.length > 5 ? ` and ${all.length - 5} more` : '')].filter(Boolean).join(' ');
  }).join(' and ');
}

/** A condition as it is typed; a list has one value on each line. */
export interface Draft { field: string; op: string; a: string; b: string }
export const draftOf = (r?: SegRule): Draft => {
  const v = r?.value, text = (x: any) => (x === undefined || x === null ? '' : String(x));
  return { field: r?.field ?? '', op: r?.op ?? 'eq', a: takes(r?.op ?? 'eq') === 'list' ? (v || []).map(text).join('\n') : text(Array.isArray(v) ? v[0] : v), b: Array.isArray(v) && r?.op === 'between' ? text(v[1]) : '' };
};
/** The draft with another condition. One value has one line: of a list that becomes one the first stays, where it can be seen. */
export const withOp = (d: Draft, op: string): Draft => ({ ...d, op, a: ['one', 'two'].includes(takes(op)) ? d.a.split('\n').find(x => x.trim()) ?? '' : d.a });
/** What the drafts say, or null while something is missing. A value nobody touched keeps its kind (yes or no, a number). */
export function rulesOf(drafts: Draft[], was: SegRule[] = []): SegRule[] | null {
  const kept = (d: Draft) => was.find(r => { const x = draftOf(r); return x.field === d.field && x.op === d.op && x.a === d.a && x.b === d.b; });
  const out = drafts.map((d): SegRule | null => {
    const same = kept(d); if (same) return same;
    const field = d.field.trim(), kind = takes(d.op), a = d.a.trim(), b = d.b.trim(); if (!field) return null;
    if (kind === 'none') return { field, op: d.op };
    if (kind === 'two') return a && b ? { field, op: d.op, value: [a, b] } : null;
    if (kind === 'list') { const value = d.a.split('\n').map(x => x.trim()).filter(Boolean); return value.length ? { field, op: d.op, value } : null; }
    return a ? { field, op: d.op, value: a } : null;
  });
  return out.length && out.every(Boolean) ? out as SegRule[] : null;
}

/** The answer of a sample that was taken, in one line. */
export const sampleSaid = (r: { name: string; rows: number; found: number; more: boolean }) => `Saved ${r.name} with ${r.rows.toLocaleString('en-US')} rows${r.more || r.found > r.rows ? ` of ${r.more ? 'more than ' : ''}${(r.more ? r.rows : r.found).toLocaleString('en-US')}` : ''}`;
