// What lines from Excel would change in a decision table, in the rows the change view of an approval reads.
import { countWords, linesOf, pairLines, type Change, type RowKind } from '../review/changes';
import { colName, type TableDef } from './tableDef';

// a column saved with an id only is known by that id, as everywhere in the table
const named = (cols?: any[]) => (cols || []).map(c => ({ ...c, name: colName(c) }));
/** Every line and column of the table after the import, paired with the table as it is. */
export function importChange(before: TableDef, after: TableDef, label: (p: string) => string): Change {
  // a sheet with line numbers says itself which line is which: a line taken out and another put in its place are two lines.
  // Without numbers the same content is the same line, then the same place
  const ids = new Set((before.rules || []).map(r => r.id)); const numbered = (after.rules || []).some(r => !!r.id && ids.has(r.id));
  const items = (d: TableDef) => linesOf('DECISION_TABLE', { definition: { inputs: named(d.inputs), outputs: named(d.outputs), rules: d.rules } }, label)
    .map(x => (numbered && x.keys[0]?.startsWith('id:') ? { ...x, own: true } : x));
  return { state: 'compared', rows: pairLines(items(before), items(after)).filter(r => !r.minor || r.kind !== 'same') };
}
export const importKinds = (c: Change): RowKind[] => (['changed', 'new', 'removed', 'moved'] as RowKind[]).filter(k => c.rows.some(r => r.kind === k));
/** "2 changed · 1 new · 3 removed · 19,994 unchanged": lines only, a new column is not a line. */
export function importWords(c: Change): string {
  const lines = c.rows.filter(r => !r.minor); const same = lines.filter(r => r.kind === 'same').length;
  return [countWords(lines), same ? `${same.toLocaleString('en-US')} unchanged` : ''].filter(Boolean).join(' · ');
}
