import { timeAgo } from '@/lib/when-words';

type Filled = { active?: { at: string } | null; latest?: { status: string; at: string } | null };
/** How fresh the rows of a data set are, in words. `failed`: the last fill did not count, so what is in use is older (or there is nothing). */
export function freshOf({ active, latest }: Filled): { word: string; note?: string; failed?: boolean } {
  if (latest?.status === 'REJECTED' && (!active || +new Date(latest.at) > +new Date(active.at)))
    return { word: 'Last fill rejected', note: [timeAgo(latest.at), active ? `still using the rows filled ${timeAgo(active.at)}` : 'nothing in use yet'].filter(Boolean).join(', '), failed: true };
  if (active) return { word: `Filled ${timeAgo(active.at)}` };
  return { word: latest?.status === 'RUNNING' ? 'Being filled now' : 'Never filled' };
}
