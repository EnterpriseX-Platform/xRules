'use client';
// Words the other decisions and calculations of the same topic work out, in run order: lets a decision link a
// calculation's result (instead of a new input word) and warns when two of them set the same word.
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';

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
