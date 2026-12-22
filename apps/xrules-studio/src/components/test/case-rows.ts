// Rows of a sheet as test cases: each column gives an input or an expected result, by its data path.

export type CaseCol = { role: 'input' | 'expected' | 'name' | 'skip'; path: string };

export function setPath(o: any, path: string, v: any) {
  const ks = path.split('.'); let cur = o;
  ks.slice(0, -1).forEach(k => { cur[k] = cur[k] && typeof cur[k] === 'object' ? cur[k] : {}; cur = cur[k]; });
  cur[ks[ks.length - 1]] = v;
}
const noValue = (v: any) => v === null || v === undefined || (typeof v === 'string' && !v.trim());

/** An empty expected cell is not checked, or must come out blank when `emptyIsBlank`: the server reads '' and null that way.
 *  An empty input cell is not sent. */
export function caseRows(cols: CaseCol[], rows: any[][], emptyIsBlank: boolean): { name: string; input: any; expected: Record<string, any> }[] {
  const nameCol = cols.findIndex(c => c.role === 'name');
  return rows.map((r, i) => {
    const input: any = {}; const expected: Record<string, any> = {};
    cols.forEach((c, ci) => {
      if (!c.path) return; const v = r[ci];
      if (c.role === 'input' && v !== null && v !== undefined && v !== '') setPath(input, c.path, v);
      if (c.role === 'expected') expected[c.path] = noValue(v) ? (emptyIsBlank ? null : '') : v;
    });
    return { name: nameCol >= 0 && r[nameCol] ? String(r[nameCol]) : `Case ${i + 1}`, input, expected };
  });
}
