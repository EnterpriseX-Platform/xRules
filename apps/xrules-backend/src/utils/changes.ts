// What an edit changed, field by field, for the audit trail (from → to). Keys in a stable order: jsonb gives them back in another one.
import { stable } from '../services/live-version.js';

export type Change = { field: string; from: any; to: any };
export const changesOf = (before: any, after: any, fields: string[]): Change[] =>
  fields.filter(f => JSON.stringify(stable(before?.[f] ?? null)) !== JSON.stringify(stable(after?.[f] ?? null))).map(f => ({ field: f, from: before?.[f] ?? null, to: after?.[f] ?? null }));
