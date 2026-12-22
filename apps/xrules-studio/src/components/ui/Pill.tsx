import { listState } from '@/lib/rule-status';
import { Status, toneOf, type Tone as Meaning } from './frame';

type Tone = 'ok' | 'warn' | 'danger' | 'info' | 'mint' | 'subtle';
// the old tone names map onto the five meanings: pass, attention, fail, draft (and blue for actions only)
const MEANING: Record<Tone, Meaning> = { ok: 'pass', mint: 'pass', warn: 'attn', danger: 'fail', info: 'draft', subtle: 'draft' };

export function Pill({ tone = 'subtle', className, children }: { tone?: Tone; dot?: boolean; className?: string; children: React.ReactNode }) {
  return <span className={className}><Status tone={MEANING[tone]}>{children}</Status></span>;
}

const WORD: Record<string, string> = { published: 'Live', active: 'Active', ok: 'OK', success: 'Succeeded', pass: 'Passed', draft: 'Draft', pending: 'Waiting for approval', running: 'Running',
  failed: 'Failed', error: 'Error', fail: 'Failed', revoked: 'Revoked', ready: 'Ready', info: 'Info', archived: 'Archived', retired: 'Retired', training: 'Training' };
/** A rule or flow in a list: approved is said, not live, because the list does not know which version callers get. */
export function ItemState({ of }: { of: any }) { const s = listState({ ...of, version: undefined }); return <Status tone={s.words === 'Approved' ? 'pass' : s.tone}>{s.words}</Status>; }
/** A state as people read it: published → Live. */
export const stateWord = (status: string): string => { const s = String(status ?? '').toLowerCase(); return WORD[s] || (s ? s[0].toUpperCase() + s.slice(1).replace(/_/g, ' ') : '—'); };
export function StatusPill({ status }: { status: string }) { return <Status tone={toneOf(status)}>{stateWord(status)}</Status>; }
/** A release of one unit: approved is not live, the columns of the environments say where it is live. */
export function ReleaseState({ status }: { status: string }) { const w = stateWord(status); return <Status tone={w === 'Approved' ? 'pass' : /^Waiting/.test(w) ? 'attn' : 'draft'}>{w}</Status>; }
