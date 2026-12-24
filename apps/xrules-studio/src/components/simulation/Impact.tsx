'use client';
// What a change is worth: approvals, limits, revenue, expected loss and profit of each version of a run, and the change from the first.
// It reads the totals of the run, so it also shows for a run that kept no rows for the dashboard.
import { Panel, Table, Td } from '@/components/pipeline/ui';
import { impactOf } from './figures';

export function Impact({ run }: { run: any }) {
  const { head, rows } = impactOf(run); if (!head.length) return null;
  return (
    <Panel title="Impact">
      <Table search={false} head={['', ...head.map(label => ({ label, right: true }))]}>
        {rows.map(r => <tr key={r.label}><Td>{r.label}</Td>{r.cells.map((c, i) => <Td key={i} className="text-right">{c}</Td>)}</tr>)}
      </Table>
    </Panel>
  );
}
