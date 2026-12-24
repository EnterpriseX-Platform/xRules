// KS, Gini and the bad rate of a run over past rows: one line for a run, a table for two of them.
import { Table, Td } from '@/components/pipeline/ui';
import { pointsText, rateText, statsText, type RunStats } from '@/lib/run-stats';

export const RunStatsLine = ({ stats }: { stats?: RunStats }) => (stats ? <div className="text-[14px] tabular-nums mt-1">{statsText(stats)}</div> : null);

export function RunStatsTable({ stats }: { stats?: { now: RunStats; before: RunStats; badRateGap: number | null } | null }) {
  if (!stats) return null; const { now, before, badRateGap } = stats; const three = (v: number) => v.toFixed(3);
  const lines: [string, number | null, number | null, (v: number) => string][] = [['KS', before.ks, now.ks, three], ['Gini', before.gini, now.gini, three], ['Bad rate of approved', before.badRateApproved, now.badRateApproved, rateText], ['Known outcomes', before.known, now.known, v => v.toLocaleString('en-US')]];
  if (badRateGap !== null) lines.splice(3, 0, ['Difference in bad rate', null, badRateGap, pointsText]);
  return (
    <div className="mb-6"><Table search={false} head={['Figure', { label: 'Before', right: true }, { label: 'Now', right: true }]}>
      {lines.map(([name, a, b, say]) => <tr key={name}><Td>{name}</Td><Td className="text-right">{a === null ? '' : say(a)}</Td><Td className="text-right">{b === null ? '' : say(b)}</Td></tr>)}
    </Table></div>
  );
}
