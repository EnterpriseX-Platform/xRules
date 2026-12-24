// The fields a run on past applications asks for: the numbers a product answers with (the line, the most it may be) and the
// columns of a data set (the bad flag, the key). For the optimiser and for champion and challenger.
import { api } from '@/lib/api';
import { answerNames } from '../rule/treeDef';
import { guessField, type FieldOption } from './measure-fields';

const NO_NUMBER = /^(string|text|bool|boolean|date|datetime|time|list|array|object)$/i;
const named = (xs: any): any[] => (Array.isArray(xs) ? xs : []).filter(x => x?.name && !NO_NUMBER.test(String(x.type || '')));
/** What a rule answers with, without the results that are said to be a text, a date or a yes and no. */
function resultsOf(d: any): { name: string; label?: string }[] {
  const def = d?.definition || {};
  switch (String(d?.type || '').toUpperCase()) {
    case 'DECISION_TREE': return answerNames(def.root).map(name => ({ name }));
    case 'SCORECARD': return [{ name: 'score' }];
    case 'LOOKUP': return named(def.columns);
    default: return Array.isArray(def.lines) ? def.lines.flatMap((l: any) => [...named([l]), ...(l?.table?.kind === 'lookup' ? (l.table.outputs || []).map((name: any) => ({ name })) : [])]) : named(def.outputs);
  }
}
/** The numbers a product works out, each once, the last steps first: they give the answer. */
export function numberResults(topic: any): FieldOption[] {
  const ids: string[] = (topic?.stages || []).flatMap((s: any) => (s?.items || []).map(String)); const ds: any[] = (topic?.decisions || []).filter((d: any) => String(d?.status).toLowerCase() !== 'archived');
  const at = (d: any) => { const i = ids.indexOf(d.id); return i < 0 ? ids.length + ds.indexOf(d) : i; }; const seen = new Set<string>();
  return [...ds].sort((a, b) => at(b) - at(a)).flatMap(resultsOf).filter(x => x.name && !seen.has(String(x.name)) && !!seen.add(String(x.name))).map(x => ({ value: String(x.name), label: String(x.label || x.name) }));
}
/** The amount a product most likely grants; the name an experiment falls back to comes first. */
export const amountOf = (results: FieldOption[]): string => results.find(x => x.value === 'linetotal')?.value || guessField(results, 'limit');

export type Column = { name: string; distinct?: number };
/** The columns of a data set from its fields; a row kept as a case holds its data under "input", and a run reads that as the row itself. */
export const columnsFrom = (fields: { field: string; distinct?: number }[]): Column[] => {
  const seen = new Set<string>(); return fields.map(f => ({ name: f.field.replace(/^input\./, ''), distinct: f.distinct })).filter(c => !seen.has(c.name) && !!seen.add(c.name));
};
/** The column that most likely says who turned bad: by its name, and it holds a few values only. */
export const badColumn = (cols: Column[]): string => {
  const few = cols.filter(c => (c.distinct ?? 2) <= 4); const like = (re: RegExp) => few.find(c => re.test(c.name.replace(/([a-z\d])([A-Z])/g, '$1_$2')))?.name;
  return like(/^bad_?flag$/i) || like(/(^|[_. ])(bad|default(ed)?|delinquent)([_. ]|$)/i) || '';
};
/** useQuery(columnsQuery(projectId, set)): the columns of a data set the person may view. */
export const columnsQuery = (projectId: string, set?: { id: string; slug: string | null } | null) => ({
  queryKey: ['run-columns', projectId, set?.id], enabled: !!set?.slug, retry: false,
  queryFn: async (): Promise<Column[]> => {
    const found = await api.get<any>(`/platform/sim-runs/fields?project_id=${encodeURIComponent(projectId)}&dataset=${encodeURIComponent(set!.slug!)}`).catch(() => null);
    if (found?.fields) return columnsFrom(found.fields);
    // a small data set that was never filled by a flow keeps its rows itself
    const own = (await api.get<any>(`/datasets/${set!.id}`))?.inline;
    return columnsFrom((Array.isArray(own) ? own : []).slice(0, 50).flatMap((r: any) => [...Object.keys(r || {}).filter(k => k !== 'input' || typeof r.input !== 'object'), ...(r?.input && typeof r.input === 'object' ? Object.keys(r.input) : [])]).map((field: string) => ({ field })));
  },
});
