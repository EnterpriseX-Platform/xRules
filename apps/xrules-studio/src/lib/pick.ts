// Lists to choose from. Whoever builds in one area names things of another (a flow names a connection, a release a rule), also
// what their team may not view: those rows carry the name only and canView = false. Lists that are pages of their own read the
// ordinary addresses, which leave such rows out.
import { api } from './api';

export type PickKind = 'rule' | 'flow' | 'topic' | 'dataset' | 'connection';
export interface Named { id: string; name: string; slug: string | null; type: string | null; status: string | null; projectId: string; /** false: there by name, it cannot be opened */ canView: boolean;
  version?: number | null; reviewState?: string | null; topicId?: string | null; inputSchema?: any; product?: string | null; /** flows: what sort of flow it is */ kind?: string | null; project?: { slug: string; name: string } }

// the first word of the key is the one of the full list, so a change that asks for that list again asks for the names too
const FROM: Record<PickKind, [key: string, path: string]> = { rule: ['rules', '/rules'], flow: ['flows', '/flows'], topic: ['topics', '/platform/topics'], dataset: ['datasets', '/datasets'], connection: ['connections', '/connections'] };

/** useQuery(namesOf('topic', projectId)) */
export const namesOf = (kind: PickKind, projectId: string | null | undefined, enabled = true) => ({
  queryKey: [FROM[kind][0], projectId, 'names'], enabled: enabled && !!projectId,
  queryFn: async (): Promise<Named[]> => { const rows = await api.get<Named[]>(`${FROM[kind][1]}?project_id=${projectId}&names=1`); return kind === 'flow' ? rows.map(r => ({ ...r, kind: r.type })) : rows; },
});
/** The names, with what the full list knows of those the person may view: the steps of a flow, the results of a rule. */
export const withDetails = <T extends { id: string }>(names: Named[] | undefined, full: T[] | undefined): (Named & Partial<T>)[] => {
  const by = new Map((full || []).map(x => [x.id, x])); return (names || []).map(n => ({ ...n, ...by.get(n.id) }) as Named & Partial<T>);
};
export const isScorecard = (r: { type?: string | null }) => /^scorecard$/i.test(String(r?.type || ''));
export const isReleased = (r: { status?: string | null }) => /^published$/i.test(String(r?.status || ''));
/** The products a page about going live names, what the team may view first. `names`: every product, for the people who release. */
export const productsNamed = (topics: { product?: string | null; canView?: boolean }[] | undefined, names?: { product?: string | null; canView?: boolean }[]): string[] =>
  Array.from(new Set([...(topics || []), ...(names || []).filter(t => t.canView), ...(names || [])].map(t => t.product).filter(Boolean))) as string[];
/** Under a list of who uses something: "and 2 more you cannot view"; "2 you cannot view" when nothing else is in it; '' without any. */
export const moreHidden = (n: number | null | undefined, shown = 1): string => (n ? `${shown ? `and ${n} more` : n} you cannot view` : '');
