// The order of My work and what each row says: what somebody else waits for comes first, the oldest first within each kind.
import { oldestFirst, type Need } from './work';

const RANK: Record<string, number> = { Approve: 0, 'Sign off': 0, Data: 1, 'Fix cases': 2, Release: 3, Promote: 4 };
export const inOrder = <T extends { type: string; since?: string }>(rows: T[]): T[] => oldestFirst(rows).sort((a, b) => (RANK[a.type] ?? 9) - (RANK[b.type] ?? 9));

/** The word on the button that opens the item. */
const WORD: Record<string, string> = { Approve: 'Review', 'Sign off': 'Review', Data: 'Open', 'Shared rule': 'Open rule' };
export const doWord = (type: string): string => WORD[type] || type;

/** Why the item waits for this person, in one line. */
export function whyOf(r: Pick<Need, 'type' | 'sub' | 'from'>): string {
  const by = (text: string, none = '') => (r.from ? `${text} ${r.from}` : none);
  if (r.type === 'Approve') return by('Approval asked by', 'Waits for your approval');
  if (r.type === 'Sign off') return by('Sign-off asked by', 'Waits for your sign-off');
  if (r.type === 'Fix cases') return [r.sub, 'Cannot be approved while a case fails'].filter(Boolean).join(' · ');
  if (r.type === 'Release') return [r.sub, by('Approved by')].filter(Boolean).join(' · ');
  if (r.type === 'Data') return [by('Data asked by', 'Data asked for'), r.sub].filter(Boolean).join(' · ');
  return r.sub ? r.sub[0].toUpperCase() + r.sub.slice(1) : '';
}

/** How long it has waited, in whole days: "since today", "1 day", "12 days"; '' without a date. */
export function waited(since?: string | null, now: Date = new Date()): string {
  const at = since ? new Date(since) : null; if (!at || isNaN(+at)) return '';
  const day = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  const n = Math.round((day(now) - day(at)) / 864e5);
  return n < 1 ? 'since today' : `${n} day${n === 1 ? '' : 's'}`;
}
