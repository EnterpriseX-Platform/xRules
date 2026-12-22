// The rows of an import before it is made: which a person can leave out, and why one cannot be written at all.
export interface ImportRow { kind: string; key: string; change: string; fields?: string[]; note?: string; /** waits for approval here, or is locked by somebody else */ locked?: any; waiting?: any; /** the person may not write it here: the reason */ blocked?: string | boolean }

export const rowKey = (r: ImportRow) => `${r.kind}:${r.key}`;
const writes = (r: ImportRow) => ['added', 'changed', 'conflict'].includes(r.change);
export const whyNot = (r: ImportRow): string => (typeof r.blocked === 'string' ? r.blocked : r.blocked ? 'You may not change this here' : '');
/** The import would write it, so the person can also choose that it does not. */
export const leavable = (r: ImportRow): boolean => writes(r) && !r.locked && !r.waiting && !r.blocked;
export const toImport = (rows: ImportRow[], out: Set<string>) => rows.filter(r => leavable(r) && !out.has(rowKey(r)));
