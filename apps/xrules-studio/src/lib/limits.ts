// Limits as the pages say them (backend platform/limits.ts): the state of one, what can be done with it, and what it would have done lately.
import type { Tone } from '@/components/ui/frame';

export interface LimitContent { name: string; when: string; effect: 'record' | 'enforce'; reason: { code: string; text: string; outcome: string } | null; startsAt: string | null; owner: string; retired?: boolean }
export interface LimitRow { id: string; projectId: string; topicId: string | null; product: string | null; state: string; live: LimitContent | null; draft: LimitContent | null; version: number; ownerName: string | null; mayEdit: boolean; reviewId: string | null }
export interface Tried { checked: number; over: number; turned: number; /** the condition gave no yes or no */ failed?: number; warnings?: string[] }

const TONE: Record<string, Tone> = { Live: 'pass', Waiting: 'attn', 'Live with changes': 'attn', 'Starts later': 'action' };
export const limitTone = (state: string): Tone => TONE[state] || 'draft';
/** What the form shows and the next request asks for: the change that waits, else what is live. */
export const contentOf = (l: Pick<LimitRow, 'draft' | 'live'>): LimitContent => (l.draft || l.live)!;
export const limitName = (l: Pick<LimitRow, 'draft' | 'live'>) => contentOf(l).name;
export const effectWords = (c: Pick<LimitContent, 'effect' | 'reason'>) => (c.effect === 'enforce' && c.reason ? `Changes the decision to ${c.reason.outcome} · ${c.reason.code}` : 'Is recorded');
/** What a person who may change it can do now. One that waits is taken back in Approvals first. */
export function limitActs(l: Pick<LimitRow, 'state' | 'draft' | 'live' | 'mayEdit'>): { edit: boolean; send: boolean; discard: boolean; end: 'Remove' | 'End' | null } {
  const free = l.mayEdit && l.state !== 'Waiting';
  return { edit: free, send: free && !!l.draft, discard: free && !!l.draft && !!l.live, end: !free ? null : l.live && !l.live.retired ? 'End' : 'Remove' };
}
const n = (x: number) => x.toLocaleString('en-US');
export function triedWords(t: Tried, effect: string): string {
  const failed = t.failed ? `. In ${n(t.failed)} it could not be worked out${effect === 'enforce' ? ': they would have got no decision' : ''}` : '';
  if (!t.checked) return `No live decision of the last 30 days could be checked${failed}`;
  return `${n(t.over)} of the last ${n(t.checked)} live decisions broke it${effect === 'enforce' ? `, ${n(t.turned)} would have been changed` : ''}${failed}`;
}
/** A moment as the date field takes it, in the time of this computer. */
export const localTime = (iso?: string | null) => { const d = new Date(iso || NaN); return isNaN(+d) ? '' : new Date(+d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 16); };
