// Rows of a sheet as test cases: each column gives an input or an expected result, by its data path.

export type CaseCol = { role: 'input' | 'expected' | 'name' | 'skip'; path: string; /** the column's own heading */ head?: string };

export function setPath(o: any, path: string, v: any) {
  const ks = path.split('.'); let cur = o;
  ks.slice(0, -1).forEach(k => { cur[k] = cur[k] && typeof cur[k] === 'object' ? cur[k] : {}; cur = cur[k]; });
  cur[ks[ks.length - 1]] = v;
}
const noValue = (v: any) => v === null || v === undefined || (typeof v === 'string' && !v.trim());

/** What a column is called inside a name: "Applicant.MonthlyIncome" and "Monthly income" both read "monthly income". */
const wordOf = (c: CaseCol) => { const w = (c.head?.trim() || c.path.split('.').pop() || '').replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/_/g, ' ').trim(); return /^[A-Z\d ]+$/.test(w) ? w : w.toLowerCase(); };
/** Short values only: a remark or a list is no name, and a number of ten digits is somebody's id or phone. */
const nameable = (v: any) => !noValue(v) && typeof v !== 'object' && String(v).trim().length <= 24 && !/\d{10,}/.test(String(v));
/** Names from the data, "age 34, income 65000": the two input columns that differ most, a third when two leave cases alike. */
export function namesFromData(cols: CaseCol[], rows: any[][]): string[] {
  const all = cols.map((c, i) => ({ c, i, kinds: new Set(rows.map(r => r[i]).filter(nameable).map(String)).size })).filter(x => x.c.role === 'input' && x.c.path && x.kinds);
  const varied = all.filter(x => x.kinds > 1);
  const best = (varied.length ? varied : all).sort((a, b) => b.kinds - a.kinds || a.i - b.i);
  const named = (n: number) => { const use = best.slice(0, n).sort((a, b) => a.i - b.i); return rows.map(r => use.filter(x => nameable(r[x.i])).map(x => `${wordOf(x.c)} ${String(r[x.i]).trim()}`).join(', ')); };
  const two = named(2);
  return new Set(two).size < rows.length && best.length > 2 ? named(3) : two;
}

/** An empty expected cell is not checked, or must come out blank when `emptyIsBlank`: the server reads '' and null that way.
 *  An empty input cell is not sent. */
export function caseRows(cols: CaseCol[], rows: any[][], emptyIsBlank: boolean): { name: string; input: any; expected: Record<string, any> }[] {
  const nameCol = cols.findIndex(c => c.role === 'name');
  const given = rows.map(r => (nameCol >= 0 && r[nameCol] ? String(r[nameCol]) : '')); const made = given.every(Boolean) ? [] : namesFromData(cols, rows);
  // the server finds a case again by its name: two rows with one name would become one case
  const taken = new Set(given.filter(Boolean));
  const nameAt = (i: number) => { if (given[i]) return given[i]; const base = made[i] || `Case ${i + 1}`; let name = base; for (let n = 2; taken.has(name); n++) name = `${base} (${n})`; taken.add(name); return name; };
  return rows.map((r, i) => {
    const input: any = {}; const expected: Record<string, any> = {};
    cols.forEach((c, ci) => {
      if (!c.path) return; const v = r[ci];
      if (c.role === 'input' && v !== null && v !== undefined && v !== '') setPath(input, c.path, v);
      if (c.role === 'expected') expected[c.path] = noValue(v) ? (emptyIsBlank ? null : '') : v;
    });
    return { name: nameAt(i), input, expected };
  });
}
