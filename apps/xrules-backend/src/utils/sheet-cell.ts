/** What a cell of a workbook shows: a list or an object as text, nothing for what is empty. Text that a spreadsheet would take for a formula is
 *  written as text: it can come from another system or from a caller. */
export function cell(v: any): any {
  if (v === null || v === undefined) return ''; if (v instanceof Date) return v;
  const x = typeof v === 'object' ? JSON.stringify(v) : v; return typeof x === 'string' && /^[=+\-@]/.test(x) ? `'${x}` : x;
}
/** A sheet with a bold heading row. */
export function sheet(wb: any, name: string, head: string[], rows: any[][], width = 22): any {
  const ws = wb.addWorksheet(name); ws.addRow(head); for (const r of rows) ws.addRow(r.map(cell));
  ws.columns.forEach((c: any) => { c.width = width; }); ws.getRow(1).font = { bold: true }; return ws;
}
