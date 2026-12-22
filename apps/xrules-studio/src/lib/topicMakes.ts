'use client';
// Words the other decisions and calculations of the same topic work out, in run order: lets a decision link a
// calculation's result (instead of a new input word) and warns when two of them set the same word.
import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';

import { answerNames } from '@/components/rule/treeDef';

/** Every step can read what the steps before it raised. */
export const RUN_WORDS = ['reasons so far', 'outcomes so far', 'top reason so far', 'top outcome so far'];
/** The names a rule puts into the run when it gives its result, by its kind (backend execute.service). */
function resultsOf(d: any): string[] {
  const def = d?.definition || {}; const names = (xs: any) => (Array.isArray(xs) ? xs : []).map((x: any) => x?.name);
  switch (String(d?.type || '').toUpperCase()) {
    case 'DECISION_TREE': return answerNames(def.root);
    case 'SCORECARD': return ['score', 'decision'];
    case 'LOOKUP': return names(def.columns);
    case 'FLOW': return (d.graph?.nodes || []).filter((n: any) => n?.type === 'output').map((n: any) => n.data?.label);
    default: return Array.isArray(def.lines) ? def.lines.flatMap((l: any) => [l?.name, ...(l?.table?.kind === 'lookup' ? l.table.outputs || [] : [])]) : names(def.outputs);
  }
}
/** Is this name worked out in the product: by another rule of it, or by the run itself? Such a name is nothing to ask IT for, whichever step gives it. */
export function useWorkedOut(topicId?: string | null, ruleId?: string): (name: string) => boolean {
  const { data: topic } = useQuery({ queryKey: ['topic', topicId], queryFn: () => api.get<any>(`/platform/topics/${topicId}`), enabled: !!topicId });
  const all = useMemo(() => new Set<string>([...RUN_WORDS, ...((topic?.decisions || []) as any[]).filter(d => d.id !== ruleId && String(d.status).toLowerCase() !== 'archived').flatMap(resultsOf).filter(Boolean).map(String)]), [topic, ruleId]);
  return name => all.has(name) || all.has(name.split('.')[0]);   // offer.limit: a part of a result
}

export type Made = { path: string; label: string; by: string; byId: string; order: number };

export function useTopicMakes(topicId?: string | null, ruleId?: string) {
  const { data: topic } = useQuery({ queryKey: ['topic', topicId], queryFn: () => api.get<any>(`/platform/topics/${topicId}`), enabled: !!topicId });
  const ds: any[] = topic?.decisions || [];
  const ids: string[] = [];
  for (const s of topic?.stages || []) for (const i of s.items || []) if (!ids.includes(i)) ids.push(i);
  for (const d of ds) if (!ids.includes(d.id)) ids.push(d.id);
  const made: Made[] = [];
  for (const d of ds) {
    const def = d.definition || {}; const order = ids.indexOf(d.id);
    if (Array.isArray(def.lines)) def.lines.forEach((l: any) => { if (l?.name) made.push({ path: String(l.name), label: String(l.label || l.name), by: d.name, byId: d.id, order }); });
    else (def.outputs || []).forEach((o: any) => { if (o?.name) made.push({ path: String(o.name), label: String(o.label || o.name), by: d.name, byId: d.id, order }); });
  }
  const myOrder = ruleId ? ids.indexOf(ruleId) : -1;
  /** Other decisions that set this word, and which one wins (the later step). */
  const alsoSetBy = (path: string) => {
    const others = made.filter(m => m.path === path && m.byId !== ruleId);
    if (!others.length) return null;
    const last = [...others].sort((a, b) => b.order - a.order)[0];
    const wins = myOrder > last.order ? 'this one' : last.by;
    return { names: Array.from(new Set(others.map(o => o.by))), wins };
  };
  return { made: made.filter(m => m.byId !== ruleId), alsoSetBy, ready: !!topic };
}
