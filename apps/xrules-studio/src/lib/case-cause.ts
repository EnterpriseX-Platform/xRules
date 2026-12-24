// Why a test case fails, in words: what is another one since it passed, who changed it and when (GET /platform/tests/:id/cause).
export interface CaseChange { action: string; by: string | null; at: string; projectId: string; item: string; entry: string; /** changes before it, since the case passed */ more: number }
export interface CauseItem { kind: string; how: 'changed' | 'new' | 'gone'; aspect?: string; names?: string[]; from?: string; to?: string; name?: string | null; hidden?: boolean; startsAt?: string; change?: CaseChange }
export interface CaseCause { since: string; certain: boolean; items: CauseItem[]; more: number }

const NOUN: Record<string, string> = { rule: 'Rule', lines: 'Rule', flow: 'Flow', product: 'Product', setting: 'Setting', word: 'Data field', list: 'List', reason: 'Reason', reasons: 'Reasons of the project', model: 'Model', dataset: 'Data set', limit: 'Limit' };
const SIDE: Record<string, string> = { steps: 'Steps', settings: 'Settings', day: 'Decision date' };
/** What came or went, beside something that was changed. */
const CAME: Record<string, [now: string, gone: string]> = { rule: ['runs now', 'no longer runs'], flow: ['runs now', 'no longer runs'], product: ['runs now', 'no longer runs'], limit: ['holds now', 'no longer holds'] };

/** "Certain cause", "Likely causes", or that nothing differs. when: the time as the page writes it. */
export function causeTitle(c: CaseCause, when: (at: string) => string): string {
  if (!c.items.length) return `Nothing it is compared by changed since it passed on ${when(c.since)}`;
  return `${c.certain ? 'Certain' : 'Likely'} cause${c.items.length + c.more > 1 ? 's' : ''}, changed since it passed on ${when(c.since)}`;
}
/** One thing that is another one now. label: the name of a data path, as the page shows it. */
export function causeText(x: CauseItem, label: (path: string) => string = p => p): string {
  const came = x.how === 'changed' ? '' : ` ${(CAME[x.kind] ?? ['is read now', 'is no longer read'])[x.how === 'new' ? 0 : 1]}`;
  if (x.hidden) return `${NOUN[x.kind] ?? 'Item'} you may not open${came}`;
  switch (x.kind) {
    case 'input': return 'Input of the case';
    case 'expected': return x.names?.length ? `Expected value${x.names.length > 1 ? 's' : ''}: ${x.names.map(p => label(p)).join(', ')}` : 'Expected values';
    case 'product': return `${(x.aspect && SIDE[x.aspect]) || 'Product'}${x.name ? `${x.aspect ? ' of' : ''} ${x.name}` : ''}${came}`;
    case 'lines': return `Lines with dates in ${x.name || 'a rule'}: another day, other lines`;
    case 'missing': return `${NOUN[x.aspect || ''] ?? 'Item'} "${x.name}" ${x.how === 'gone' ? 'is found now' : 'is not found'}`;
    case 'day': return x.from && x.to ? `Day it was decided for: ${x.from}, now ${x.to}` : 'Day it was decided for';
    case 'program': return `Version of the program: ${x.from}, now ${x.to}`;
    case 'other': return 'Something its rules read';
    default: return `${NOUN[x.kind] ?? x.kind}${x.name ? ` ${x.name}` : ''}${came}`;
  }
}
/** Who changed it last and when, and how many changes came before that. */
export const changeText = (c: CaseChange, when: (at: string) => string) => [c.by || 'Not recorded', when(c.at)].join(', ');
export const earlierText = (c: CaseChange) => (c.more > 0 ? `${c.more} earlier change${c.more === 1 ? '' : 's'}` : '');
/** The change history of the item, with this entry open. */
export const changeHref = (c: CaseChange) => `/p/${c.projectId}/audit-trail?item=${encodeURIComponent(c.item)}&entry=${encodeURIComponent(c.entry)}`;
