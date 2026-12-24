'use client';
// Where a release went: by whom, why, and what was checked before it. Newest first; nothing where it was not moved yet.
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { fmtTime } from '@/components/pipeline/ui';

type Move = { at: string; environment: string; by: string | null; requestedBy: string | null; approvedBy: string | null; note: string | null;
  checks: { gate: string; ranBefore?: boolean; tests?: { total: number; passed: number }; products?: { product: string; checks: number; passed: number }[] } | null };
/** "Gold Card 12 of 12 checks · 5 of 5 tests"; empty where nothing was asked for. */
export const checked = (c: Move['checks']): string => (!c ? '' : c.ranBefore ? 'Ran there before' : [...(c.products || []).map(p => `${p.product} ${p.passed} of ${p.checks} checks`), ...(c.tests?.total ? [`${c.tests.passed} of ${c.tests.total} tests`] : [])].join(' · '));
/** Who asked and who agreed, where a request was behind it; else who did it. */
export const people = (m: Pick<Move, 'by' | 'requestedBy' | 'approvedBy'>): string => (m.approvedBy ? [m.requestedBy && `asked by ${m.requestedBy}`, `approved by ${m.approvedBy}`].filter(Boolean).join(', ') : m.by || '');

export function Moves({ releaseId }: { releaseId: string }) {
  const { data } = useQuery({ queryKey: ['release-moves', releaseId], queryFn: () => api.get<{ moves?: Move[] }>(`/releases/${releaseId}`) });
  const moves = data?.moves || []; if (!moves.length) return null;
  return (
    <section>
      <h3 className="m-0 mb-1 text-[14px] font-semibold text-[#161616]">Moves</h3>
      <ul className="m-0 p-0 list-none border-t border-[#e0e0e0]">{moves.map((m, i) => (
        <li key={i} className="py-2 border-b border-[#e0e0e0] break-words">
          <div>{m.environment} <span className="text-[13px] text-[#525252]">{fmtTime(m.at)}</span></div>
          {m.note && <div>{m.note}</div>}
          {[people(m), checked(m.checks)].filter(Boolean).map(t => <div key={t} className="text-[13px] text-[#525252]">{t}</div>)}
        </li>))}</ul>
    </section>
  );
}
