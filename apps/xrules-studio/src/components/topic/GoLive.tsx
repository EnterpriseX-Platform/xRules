'use client';
// 7 · Go live: what is approved and not in a release, the release that holds it, what each environment runs and since when,
// and the one thing to do next, or who it is waiting for.
import Link from 'next/link';
import { Status } from '@/components/ui/frame';
import { fmtTime } from '@/components/pipeline/ui';
import { liveNote } from '@/lib/product-stage';
import type { Journey, JourneyStep } from './TopicJourney';

const th = 'text-left font-semibold px-4 h-10'; const td = 'px-4 py-3 align-top';
const primary = 'h-10 pl-4 pr-8 inline-flex items-center text-[14px] bg-[#0f62fe] text-white hover:bg-[#0353e9] hover:no-underline hover:text-white';

export function GoLiveStep({ projectId, topic, journey: j, onPick }: { projectId: string; topic: any; journey: Journey | undefined; onPick: (s: JourneyStep) => void }) {
  if (!j) return <div className="h-40 bg-white border border-[#e0e0e0]" aria-busy="true" />;
  const n = j.next; const live = j.steps.golive.done;
  // with no release live here, callers get what is approved the moment it is approved; a release is then a choice
  const atOnce = j.served?.by === 'approval'; const waits = atOnce ? [] : j.notReleased;
  // an older version is live and what changed since is still with the author or the approver: that comes before any release
  const open = atOnce && j.state.live && j.steps.approval?.missing?.length ? j.steps.approval.missing : [];
  const row = (title: string, children: React.ReactNode) => <div className="grid gap-x-6 gap-y-1 sm:grid-cols-[240px_minmax(0,1fr)] px-4 py-3 border-b border-[#e0e0e0] last:border-b-0 text-[14px]"><div className="text-[#525252]">{title}</div><div className="text-[#161616]">{children}</div></div>;
  const item = (x: Journey['notReleased'][number]) => <li key={x.id}><Link href={x.kind === 'flow' ? `/p/${projectId}/flows/${x.id}` : `/p/${projectId}/rules/${x.id}`} className="text-[#0f62fe] hover:underline">{x.name}</Link> <span className="text-[#525252]">version {x.version}</span></li>;
  return (
    <div className="space-y-6">
      <section>
        <div className="flex flex-wrap items-center gap-4 mb-2">
          <h2 className="m-0 flex-1 text-[16px] text-[#161616]">Go live</h2>
          {topic.product && n?.kind !== 'gate' && <Link href={`/p/${projectId}/go-live?product=${encodeURIComponent(topic.product)}`} className="h-10 px-4 inline-flex items-center text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8] hover:no-underline">Ready to go live?</Link>}
          {n?.allowed && (n.href ? <Link href={n.href} data-kind="primary" className={primary}>{n.label}</Link> : <button type="button" data-kind="primary" className={primary} onClick={() => onPick('approval')}>{n.label}</button>)}
        </div>
        <div className="bg-white border border-[#e0e0e0]" data-testid="go-live">
          {j.served && row('What callers get', atOnce ? <>{j.state.live === false ? 'Nothing yet. Callers' : 'Callers'} get each approval at once. Make a release to choose the moment.</> : liveNote(j))}
          {!atOnce && row('Approved, not in a release', waits.length ? <ul className="m-0 p-0 list-none space-y-1">{waits.map(item)}</ul> : j.release ? 'Nothing: the release holds all of it' : 'Nothing is approved yet')}
          {(!atOnce || j.release) && row('Release that holds it', j.release ? <><Link href={j.release.href || (n?.href && /units$/.test(n.href) ? n.href : `/p/${projectId}/releases`)} className="text-[#0f62fe] hover:underline">{j.release.name}</Link> <span className="text-[#525252]">made {fmtTime(j.release.createdAt)}</span></> : 'No release holds what is approved now')}
          {row('Next', open.length ? <>{open.join('. ')}. <button type="button" className="text-[#0f62fe] hover:underline" onClick={() => onPick('approval')}>Open Approval</button></> : live && (!n || atOnce) ? `Nothing: this product is live${n?.allowed ? `. ${n.label} to choose when the next change goes live` : ''}` : !n ? '—' : n.allowed ? n.label : <>{n.label}. Waiting on <b className="font-semibold">{n.waitingOn}</b></>)}
        </div>
      </section>
      <section>
        <h2 className="text-[16px] text-[#161616] mb-2">Environments</h2>
        <div className="bg-white border border-[#e0e0e0] overflow-x-auto">
          {j.environments.length ? (
            <table className="w-full text-[14px]">
              <thead><tr className="bg-[#e0e0e0]"><th className={th}>Environment</th><th className={th}>Live release</th><th className={th}>Since</th><th className={th}>This product there</th></tr></thead>
              <tbody>{j.environments.map(e => (
                <tr key={e.name} className="border-b border-[#e0e0e0] last:border-b-0">
                  <td className={td}>{e.name}</td>
                  <td className={td}>{e.release?.name || 'None'}</td>
                  <td className={`${td} text-[#525252] tabular-nums`}>{e.since ? fmtTime(e.since) : '—'}</td>
                  <td className={td}><Status tone={e.current || (atOnce && e.name === j.served?.environment && j.state.live) ? 'pass' : e.holds ? 'attn' : 'draft'}>{e.current ? 'What is approved now' : e.holds ? 'An earlier version' : atOnce && e.name === j.served?.environment ? 'Each approval at once' : 'Not there'}</Status></td>
                </tr>))}</tbody>
            </table>
          ) : <div className="px-4 py-4 text-[14px] text-[#525252]">This project has no environments. {j.may.release ? <Link href={`/p/${projectId}/releases?new=environment`} className="text-[#0f62fe]">Add an environment</Link> : null}</div>}
        </div>
      </section>
    </div>
  );
}
