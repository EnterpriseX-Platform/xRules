import { Status, toneOf, type Tone as Meaning } from './frame';

type Tone = 'ok' | 'warn' | 'danger' | 'info' | 'mint' | 'subtle';
// the old tone names map onto the five meanings: pass, attention, fail, draft (and blue for actions only)
const MEANING: Record<Tone, Meaning> = { ok: 'pass', mint: 'pass', warn: 'attn', danger: 'fail', info: 'draft', subtle: 'draft' };

export function Pill({ tone = 'subtle', className, children }: { tone?: Tone; dot?: boolean; className?: string; children: React.ReactNode }) {
  return <span className={className}><Status tone={MEANING[tone]}>{children}</Status></span>;
}

const WORD: Record<string, string> = { published: 'Live', active: 'Active', ok: 'OK', success: 'Succeeded', pass: 'Passed', draft: 'Draft', pending: 'Waiting approval', running: 'Running',
  failed: 'Failed', error: 'Error', fail: 'Failed', revoked: 'Revoked', ready: 'Ready', info: 'Info', archived: 'Archived', retired: 'Retired', training: 'Training' };
export function StatusPill({ status }: { status: string }) {
  const s = String(status ?? '').toLowerCase();
  const w = WORD[s] || (s ? s[0].toUpperCase() + s.slice(1).replace(/_/g, ' ') : '—');
  return <Status tone={toneOf(s)}>{w}</Status>;
}
