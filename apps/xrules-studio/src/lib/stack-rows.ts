import { useEffect, type RefObject } from 'react';
// A table in a narrow box shows each row as a block: the title, then one small line with the other cells
// (globals.css › .stacked). The width of the table's own box decides, not the window's.
export const STACK_AT = 640;
/** a plain table cannot drop columns as the list does, so it stacks a little earlier (the width a 1000px window leaves) */
export const STACK_TABLE_AT = 720;
/** columns whose values say what they are; any other column brings its name along */
const PLAIN = new Set(['', 'type', 'kind', 'status', 'stage', 'state', 'owner', 'product', 'project', 'team', 'teams', 'role', 'version', 'when', 'tags', 'name', 'email', 'environment', 'actions']);
export const needsName = (header: string) => !PLAIN.has(header.trim().toLowerCase());
const CONTROL = 'button, a, input, select, textarea, svg, img, [role="switch"]';

/** Gives every cell its column's name, and marks the cells with nothing to say. */
export function nameCells(table: HTMLTableElement) {
  const heads = Array.from(table.tHead?.rows[0]?.cells || []).map(h => (h.dataset.name ?? h.textContent ?? '').trim());
  for (const row of Array.from(table.tBodies).flatMap(b => Array.from(b.rows))) {
    if (row.cells.length !== heads.length) continue; // a group's line, or an opened row's details
    Array.from(row.cells).forEach((c, i) => {
      const none = ['', '—', '-'].includes((c.textContent || '').trim()) && !c.querySelector(CONTROL);
      c.toggleAttribute('data-none', none);
      if (needsName(heads[i]) && !c.dataset.cell) c.dataset.of = heads[i]; else delete c.dataset.of;
    });
  }
}
export function useStackedRows(box: RefObject<HTMLElement>, on: boolean) {
  useEffect(() => {
    const table = on && box.current?.querySelector('table'); if (!table) return;
    nameCells(table);
    const mo = new MutationObserver(() => nameCells(table));
    mo.observe(table, { childList: true, subtree: true, characterData: true });
    return () => mo.disconnect();
  }, [box, on]);
}
