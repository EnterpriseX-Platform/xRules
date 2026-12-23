// Which cells of the settings sheet a person may change: a column belongs to its product, and the name of a setting (0) is read by
// every product that has a value for it. The server refuses the same.
export function mayCell(may: (product: string) => boolean, products: string[], row: { id?: string; values: Record<string, any>; /** products with a value here that the person may not view */ hidden?: number }, ci: number): boolean {
  if (ci > 0) return may(products[ci - 1]);
  return !row.id || !row.hidden && Object.keys(row.values).filter(p => String(row.values[p] ?? '').trim() !== '').every(may);
}
