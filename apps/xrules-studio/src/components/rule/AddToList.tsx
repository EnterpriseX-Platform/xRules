'use client';
// A value typed in a rule that the word's list does not have yet: one click adds it to that list.
import { useParams } from 'next/navigation';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { afterSharedSave } from '@/lib/saved-note';
import type { Term } from '@/lib/terms';
import { valueLabel } from '@/lib/terms';
import { useSentAgain } from '@/components/vocab/SentAgain';

/** A word with a list: a value set, or a list of values typed on the word. */
export const listOf = (t?: Term) => (t && (t.valueSetId || t.valueSet || (t.type === 'enum' && (t.values || []).length)) ? (t.valueSet?.name || t.term) : null);

/** Is this a value the word's list does not have? Numbers, other words, formulas and dates are not values of a list. */
export function isNewValue(v: any, t: Term | undefined, terms: Term[]) {
  const x = String(v ?? '').trim().replace(/^"(.*)"$/, '$1');
  if (!x || !t || !listOf(t)) return false;
  if (terms.some(w => w.path === x || w.term?.toLowerCase() === x.toLowerCase())) return false;
  if (!isNaN(Number(x.replace(/,/g, ''))) || /^GROUP:/i.test(x) || /[*/+×÷()^]|\s-\s|\bago$|^today$|^in \d/i.test(x)) return false;
  const vs = t.values || [];
  return !vs.includes(x) && !vs.some(o => valueLabel(o).toLowerCase() === x.toLowerCase());
}

export function AddToList({ value, term }: { value: string; term: Term }) {
  const { projectId } = useParams<{ projectId: string }>();
  const qc = useQueryClient();
  const add = useMutation({ meta: { failLabel: "Couldn't add the value" },
    mutationFn: () => api.post<{ list: string }>('/platform/vocabulary/add-value', { projectId, path: term.path, value: value.replace(/^"(.*)"$/, '$1') }),
    onSuccess: r => { afterSharedSave(qc, r); qc.invalidateQueries({ queryKey: ['vocab', projectId] }); qc.invalidateQueries({ queryKey: ['value-sets', projectId] }); } });
  const list = listOf(term); const again = useSentAgain(projectId);
  if (add.isSuccess) return <span className="text-[12px] text-[#198038]">Added to {list}</span>;
  return (
    <><button type="button" disabled={add.isPending || again.busy} onClick={() => again.ask({ values: [{ path: term.path, value: value.replace(/^"(.*)"$/, '$1') }] }, () => add.mutate(), 'Add anyway')} title={`${value.replace(/^"(.*)"$/, '$1')} is not in ${list} yet`}
      className="h-6 px-1 text-[12px] text-[#0f62fe] hover:underline disabled:text-[#8d8d8d] whitespace-nowrap">+ Add to list</button>{again.dialog && <span onClick={e => e.stopPropagation()}>{again.dialog}</span>}</>
  );
}
