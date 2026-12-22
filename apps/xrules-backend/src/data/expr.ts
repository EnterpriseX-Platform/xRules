// Compile an expression once and call it many times (per row); read by our own reader, it is never run as JavaScript.
// Variables available: row fields directly (unitPrice), `row`, plus anything in `extra`.
import { readExpression } from '../services/sandbox-expr.js';

export function compile(expr: string): (row: Record<string, any>, extra?: Record<string, any>) => any {
  const run = readExpression(expr);
  return (row, extra) => run({ ...(extra || {}), ...row, row });
}

export function keyOf(row: Record<string, any>, fields: string[]): string {
  return fields.map(f => {
    const v = row[f] ?? row[f.toUpperCase()] ?? row[f.toLowerCase()];
    return v === undefined || v === null ? '' : String(v).trim();
  }).join('|');
}
