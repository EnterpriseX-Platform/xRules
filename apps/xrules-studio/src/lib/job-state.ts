import type { Tone } from '@/components/ui/frame';

const STATES: Record<string, { word: string; tone: Tone; open?: boolean }> = {
  WAITING: { word: 'Waiting', tone: 'attn', open: true }, RUNNING: { word: 'Running', tone: 'action', open: true },
  COMPLETED: { word: 'Done', tone: 'pass' }, ERROR: { word: 'Failed', tone: 'fail' }, CANCELLING: { word: 'Stopping', tone: 'attn' }, CANCELLED: { word: 'Stopped', tone: 'draft' },
};
/** The state of a job in a plain word; `open`: it has not ended and can still be stopped. */
export function jobState(state?: string | null): { word: string; tone: Tone; open: boolean } {
  const s = STATES[String(state || '').toUpperCase()]; if (s) return { ...s, open: !!s.open };
  const w = String(state || 'unknown').toLowerCase().replace(/_/g, ' '); return { word: w[0].toUpperCase() + w.slice(1), tone: 'draft', open: false };
}
/** "2 min 5 s"; empty before it starts, up to now while it runs. */
export function jobTook(startedAt?: string | null, finishedAt?: string | null, now = Date.now()): string {
  if (!startedAt) return '';
  const s = ((finishedAt ? +new Date(finishedAt) : now) - +new Date(startedAt)) / 1000; const n = Math.round(s);
  return n < 1 ? 'under 1 s' : n < 60 ? `${n} s` : n < 3600 ? `${Math.floor(n / 60)} min ${n % 60} s` : `${Math.floor(n / 3600)} h ${Math.floor((n % 3600) / 60)} min`;
}
