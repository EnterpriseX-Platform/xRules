'use client';
// 7 · Go live: what callers get, which version of each rule answers in each environment, the release that holds what is approved,
// and what is next, or who it is waiting for. The one button for it is in the page head (GoLiveNext).
import Link from 'next/link';
import { Empty, Status } from '@/components/ui/frame';
import { Btn, Table, Td, fmtTime } from '@/components/pipeline/ui';
import { liveNote } from '@/lib/product-stage';
import type { Journey, JourneyStep } from './TopicJourney';

const link = 'text-[#0f62fe] hover:underline';
const labelOf = (n: NonNullable<Journey['next']>) => (n.kind === 'release' ? 'Create release' : n.label);
/** With no release live here, callers get what is approved the moment it is approved; a release is then a choice. */
const isAtOnce = (j: Journey) => j.served?.by === 'approval';
/** An older version is live and what changed since is still with the author or the approver: that comes before any release. */
const openChanges = (j: Journey): string[] => (isAtOnce(j) && j.state.live && j.steps.approval?.missing?.length ? j.steps.approval.missing : []);

/** The next step of the product as the page's one filled button; nothing when it is somebody else's turn. */
export function GoLiveNext({ journey: j, onPick }: { journey: Journey | undefined; onPick: (s: JourneyStep) => void }) {
  if (!j) return null;
  const n = j.next;
  if (openChanges(j).length) return <Btn onClick={() => onPick('approval')}>Open Approval</Btn>;
  if (!n?.allowed) return null;
  return n.href ? <Link href={n.href} data-kind="primary" className="h-9 rounded px-3.5 inline-flex items-center text-[13px] whitespace-nowrap bg-[#0f62fe] text-white hover:bg-[#0353e9] hover:no-underline hover:text-white">{labelOf(n)}</Link>
    : <Btn onClick={() => onPick('approval')}>{labelOf(n)}</Btn>;
}

export function GoLiveStep({ projectId, topic, journey: j, onPick }: { projectId: string; topic: any; journey: Journey | undefined; onPick: (s: JourneyStep) => void }) {
  if (!j) return <div className="h-40" aria-busy="true" />;
  const n = j.next; const atOnce = isAtOnce(j); const waits = atOnce ? [] : j.notReleased; const open = openChanges(j);
  const row = (title: string, children: React.ReactNode) => <div className="grid gap-x-6 gap-y-1 sm:grid-cols-[200px_minmax(0,1fr)] py-2.5 border-b border-[#e0e0e0] text-[14px]"><div className="text-[#525252]">{title}</div><div className="text-[#161616]">{children}</div></div>;
  const outside = new Set(waits.map(x => x.id));
  const items: NonNullable<Journey['items']> = j.items || waits.map(x => ({ id: x.id, kind: x.kind, name: x.name, approved: x.version, live: null }));
  const stateOf = (x: typeof items[number]): ['pass' | 'attn' | 'draft', string] => (x.approved === null ? ['draft', 'Not approved yet'] : x.live === x.approved ? ['pass', 'Live']
    : outside.has(x.id) ? ['attn', 'Approved, not in a release'] : j.release ? ['attn', `Waits in ${j.release.name}`] : ['attn', 'Approved, not live']);
  // what callers do not get yet comes first
  const rows = items.map(x => ({ x, state: stateOf(x) })).sort((a, b) => Number(a.state[0] === 'pass') - Number(b.state[0] === 'pass'));
  const version = (v: number | null) => (v === null ? 'None' : `Version ${v}`);
  return (
    <div className="space-y-6">
      <div data-testid="go-live">
        {j.served && row('What callers get', atOnce ? <>{j.state.live === false ? 'Nothing yet. Callers' : 'Callers'} get each approval at once. Make a release to choose the moment.</> : liveNote(j))}
        {(!atOnce || j.release) && row('Release that holds it', j.release ? <><Link href={j.release.href || (n?.href && /units$/.test(n.href) ? n.href : `/p/${projectId}/releases`)} className={link}>{j.release.name}</Link> <span className="text-[#525252]">made {fmtTime(j.release.createdAt)}</span></> : 'No release holds what is approved now')}
        {row('Next', <>{open.length ? <>{open.join('. ')}. <button type="button" className={link} onClick={() => onPick('approval')}>Open Approval</button></>
          : j.steps.golive.done && (!n || atOnce) ? `Nothing: this product is live${n?.allowed ? `. ${labelOf(n)} to choose when the next change goes live` : ''}` : !n ? '—' : n.allowed ? labelOf(n) : <>{labelOf(n)}. Waiting on <b className="font-semibold">{n.waitingOn}</b></>}
          {topic.product && n?.kind !== 'gate' && <Link href={`/p/${projectId}/go-live?product=${encodeURIComponent(topic.product)}`} className={`ml-3 ${link}`}>Ready to go live?</Link>}</>)}
      </div>
      <section>
        <h2 className="m-0 mb-2 text-[16px] text-[#161616]">Environments</h2>
        <Table search={false} head={['Environment', 'Live release', 'Since', 'This product there']}
          empty={j.environments.length ? undefined : <Empty action={j.may.release && <Link href={`/p/${projectId}/releases?new=environment`} className={link}>Add an environment</Link>}>This project has no environments</Empty>}>
          {j.environments.map(e => (
            <tr key={e.name}>
              <Td>{e.name}</Td><Td>{e.release?.name || 'None'}</Td><Td>{e.since ? fmtTime(e.since) : '—'}</Td>
              <Td><Status tone={e.current || (atOnce && e.name === j.served?.environment && j.state.live) ? 'pass' : e.holds ? 'attn' : 'draft'}>{e.current ? 'What is approved now' : e.holds ? 'An earlier version' : atOnce && e.name === j.served?.environment ? 'Each approval at once' : 'Not there'}</Status></Td>
            </tr>))}
        </Table>
      </section>
      {rows.length > 0 && <section>
        <h2 className="m-0 mb-2 text-[16px] text-[#161616]">Versions{j.served?.environment ? ` in ${j.served.environment}` : ''}</h2>
        <Table head={['Rule', 'Live', 'Approved', 'State']}>
          {rows.map(({ x, state }) => <tr key={x.id}>
            <Td className="!whitespace-normal"><Link href={x.kind === 'flow' ? `/p/${projectId}/flows/${x.id}` : `/p/${projectId}/rules/${x.id}`} className={link}>{x.name}</Link></Td>
            <Td>{version(x.live)}</Td><Td>{version(x.approved)}</Td><Td><Status tone={state[0]}>{state[1]}</Status></Td></tr>)}
        </Table>
      </section>}
    </div>
  );
}
