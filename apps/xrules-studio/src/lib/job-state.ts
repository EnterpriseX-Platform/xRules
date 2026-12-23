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

const CODES: Record<string, string> = { JOB_TIMEOUT: 'It took longer than the time allowed', JOB_VALIDATION_ERROR: 'The input was not accepted', JOB_USER_CANCELED: 'Stopped by a person' };
/** Why a job did not finish, in words; empty for one that did or that still runs. */
export function jobWhy(j: { state?: string | null; statusCode?: string | null; error?: unknown }): string {
  const s = String(j.state || '').toUpperCase(); if (s !== 'ERROR' && s !== 'CANCELLED') return '';
  const code = CODES[String(j.statusCode || '')];
  const error = !j.error ? '' : typeof j.error === 'string' ? j.error : String((j.error as { message?: unknown }).message ?? JSON.stringify(j.error));
  return [code, error].filter(Boolean).join(': ') || (s === 'ERROR' ? 'The flow stopped without saying why' : '');
}
/** Failed first, then the ones still open, then the rest; within each the order they came in (newest first). */
export function jobsInOrder<T extends { state?: string | null }>(jobs: T[]): T[] {
  const place = (j: T) => (String(j.state || '').toUpperCase() === 'ERROR' ? 0 : jobState(j.state).open ? 1 : 2);
  return jobs.map((j, i) => ({ j, i })).sort((a, b) => place(a.j) - place(b.j) || a.i - b.i).map(x => x.j);
}
