// A step that writes a row may refuse an empty key (refuseEmptyKey, a choice of the step): without it a missing application number
// becomes a row nobody finds again, or one that the next empty number overwrites.
import { AppError } from '../utils/errors.js';

/** Nothing there to find a row by. 0 and false are values. */
export const isEmpty = (v: unknown) => v === undefined || v === null || (typeof v === 'string' && !v.trim());
/** The rows are the same at the next try, so a step does not try again. */
export const isEmptyKey = (e: any) => e?.code === 'EMPTY_KEY';

/** Throws for the first key column of the row that is empty. What came with the request is the caller's to mend (400), anything else is a fault of the flow. */
export function assertKey(step: string, data: any, row: Record<string, any>) {
  if (!data.refuseEmptyKey) return;
  for (const column of (data.key || []) as string[]) {
    if (!isEmpty(row[column])) continue;
    const from = String((data.fields || []).find((f: any) => f?.column === column)?.from || '');
    const message = `"${from.replace(/^input\.(body\.)?/, '') || column}" is empty: it is the key of the row to write`;
    throw new AppError('EMPTY_KEY', message, /^input\./.test(from) ? 400 : 500, [{ step, message }]);
  }
}
