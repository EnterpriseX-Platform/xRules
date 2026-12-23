'use client';
// Data health: the data that needs somebody first (the latest rows refused, not updated, never loaded), what is fresh folded
// under it, then the connections, those that cannot be reached first.
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight } from 'lucide-react';
import { api } from '@/lib/api';
import { Notice, PageHead, Table, Td, Tag, fmtTime } from '@/components/pipeline/ui';
import { Empty } from '@/components/ui/frame';

const OLD = 36;      // hours, as Overview counts it
type State = [rank: number, tone: 'red' | 'orange' | 'gray' | 'green', word: string];
const stateOf = (d: any): State => (d.stale ? [0, 'red', 'Rejected'] : d.ageHours === null || d.ageHours === undefined ? [2, 'gray', 'No data yet'] : d.ageHours > OLD ? [1, 'orange', 'Old'] : [3, 'green', 'Fresh']);
const connState = (c: any): State => (!c.lastTest ? [2, 'gray', 'Not tested'] : !c.lastTest.ok ? [0, 'red', 'Down'] : c.lastTest.readOnly && !c.lastTest.readOnly.verified ? [1, 'orange', 'Can write'] : [3, 'green', 'Reachable']);
const age = (h: number) => (h >= 48 ? `${Math.round(h / 24)} days old` : `${h} hour${h === 1 ? '' : 's'} old`);
const cell = '!whitespace-normal break-words py-2 leading-5'; const small = 'text-[12.5px] leading-[18px] text-[#525252]';

export default function DataHealthPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const { data: h, error } = useQuery({ queryKey: ['mon-dh', projectId], queryFn: () => api.get<any>(`/platform/monitor/data-health?project_id=${projectId}`), refetchInterval: 30000 });
  if (!h) return <div className="page-pad"><PageHead title="Data health" />{error ? <Notice kind="error">{(error as Error).message}</Notice> : <div className="h-64 bg-white" aria-busy="true" />}</div>;
  // the list of all projects does not say which project a data set is in
  const home = projectId.startsWith('_') ? '' : `/p/${projectId}`;
  const sets = (h.datasets as any[]).map(d => ({ d, state: stateOf(d) })).sort((a, b) => a.state[0] - b.state[0] || (b.d.ageHours ?? 0) - (a.d.ageHours ?? 0));
  const waiting = sets.filter(x => x.state[0] < 3), fresh = sets.filter(x => x.state[0] === 3);
  const conns = (h.connections as any[]).map(c => ({ c, state: connState(c) })).sort((a, b) => a.state[0] - b.state[0]);
  const table = (rows: typeof sets, empty?: React.ReactNode) => (
    <Table head={['Data set', { label: 'State', width: '150px' }, { label: 'Updated', width: '190px' }, { label: 'Latest run', width: '210px' }]} empty={rows.length ? null : empty}>
      {rows.map(({ d, state: [, tone, word] }) => (
        <tr key={d.id}>
          <Td className={cell}>{home ? <Link href={`${home}/data-sets/${d.id}`} className="text-[#0f62fe] hover:underline">{d.name || d.slug}</Link> : d.name || d.slug}<div className={small}>{Number(d.rows || 0).toLocaleString()} rows</div></Td>
          <Td><Tag tone={tone}>{word}</Tag></Td>
          <Td className={cell}>{d.activeAt ? <>{fmtTime(d.activeAt)}{d.ageHours != null && <div className={small}>{age(d.ageHours)}</div>}</> : '—'}</Td>
          <Td className={cell}>{d.lastStatus ? <>{d.lastStatus === 'REJECTED' ? 'Refused' : 'Passed'}, {fmtTime(d.lastAt)}{d.rejectedRows > 0 && <div className={small}>{d.rejectedRows.toLocaleString()} rows rejected</div>}</> : '—'}</Td>
        </tr>))}
    </Table>);
  return (
    <div className="page-pad">
      <PageHead title="Data health" />
      <h2 className="text-[16px] mb-2">Data sets</h2>
      {(waiting.length > 0 || !sets.length || !fresh.length) && table(waiting, <Empty>No data sets yet</Empty>)}
      {fresh.length > 0 && (!waiting.length ? table(fresh) : (
        <details className="group mt-2"><summary className="h-10 flex items-center gap-2 cursor-pointer text-[14px] text-[#0f62fe]"><ChevronRight aria-hidden className="h-4 w-4 group-open:rotate-90" />Fresh, {fresh.length}</summary>{table(fresh)}</details>))}
      <h2 className="text-[16px] mt-6 mb-2">Connections</h2>
      <Table head={['Connection', { label: 'State', width: '150px' }, { label: 'Last test', width: '190px' }, { label: 'Read-only', width: '210px' }]} empty={conns.length ? null : <Empty>No connections yet</Empty>}>
        {conns.map(({ c, state: [, tone, word] }) => (
          <tr key={c.id}>
            <Td className={cell}>{home ? <Link href={`${home}/connections`} className="text-[#0f62fe] hover:underline">{c.name || c.slug}</Link> : c.name || c.slug}<div className={small}>{c.type}{c.lastTest && !c.lastTest.ok && c.lastTest.error ? ` · ${c.lastTest.error}` : ''}</div></Td>
            <Td><Tag tone={tone}>{word}</Tag></Td>
            <Td className={cell}>{c.lastTest ? <>{fmtTime(c.lastTest.at)}{c.lastTest.ok && c.lastTest.ms != null && <div className={small}>{c.lastTest.ms} ms</div>}</> : '—'}</Td>
            <Td>{c.lastTest?.readOnly ? (c.lastTest.readOnly.verified ? 'Verified' : 'No, it can write') : '—'}</Td>
          </tr>))}
      </Table>
    </div>
  );
}
