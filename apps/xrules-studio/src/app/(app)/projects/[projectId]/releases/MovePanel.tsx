'use client';
// The right side of Releases: what a release changes (against another one) and the checks of a move, by team.
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight } from 'lucide-react';
import { api } from '@/lib/api';
import { Status, type Tone } from '@/components/ui/frame';
import { byKind, type Change, type Check, type Rel } from '@/lib/release-moves';

const KIND_LABEL: Record<string, string> = { words: 'Data', valueSets: 'Lists of values', reasonCodes: 'Reasons', productSettings: 'Settings', topics: 'Products', rules: 'Rules', flows: 'Flows', apis: 'APIs', testCases: 'Test cases', connections: 'Connections' };
const ONE: Record<string, string> = { topics: 'product', rules: 'rule', flows: 'flow', apis: 'API', testCases: 'test case' };
const many = (n: number, k: string) => `${n} ${n === 1 ? ONE[k] : k === 'apis' ? 'APIs' : KIND_LABEL[k].toLowerCase()}`;
/** "3 products · 12 rules · 2 flows" */
export const contents = (r: any) => r.manifest?.counts
  ? ['topics', 'rules', 'flows', 'apis', 'testCases'].filter(k => r.manifest.counts[k]).map(k => many(r.manifest.counts[k], k)).join(' · ')
  : `${many(r.manifest?.rules?.length ?? 0, 'rules')} · ${many(r.manifest?.flows?.length ?? 0, 'flows')} · versions only`;

const h3 = 'm-0 mb-1 text-[14px] font-semibold text-[#161616]';

/** What `to` changes against `from`, by kind; each kind opens to its items. */
export function ReleaseChanges({ title, from, to, none }: { title: string; from?: Rel; to: Rel; /** what to say when there is nothing to compare with */ none: string }) {
  const same = from?.id === to.id;
  const { data: diff, error } = useQuery({ queryKey: ['release-compare', from?.id, to.id], enabled: !!from && !same, queryFn: () => api.get<any>(`/platform/ops/compare?from=${from!.id}&to=${to.id}`) });
  const changes = (diff?.changes || []) as Change[];
  return (
    <section>
      <h3 className={h3}>{title}{diff && changes.length > 0 && <span className="ml-2 font-normal text-[#525252] tabular-nums">{changes.length}</span>}</h3>
      {!from ? <div>{none}<div className="text-[13px] text-[#525252]">{contents(to)}</div></div>
        : same ? <div>Nothing: it is the same release</div>
        : error ? <div className="text-[#da1e28] break-words">{String((error as any).message)}</div>
        : !diff ? <div className="h-8 bg-[#f4f4f4]" aria-busy="true" />
        : !changes.length ? <div>Nothing: both hold the same</div>
        : <>
          <div className="mb-1 text-[13px] text-[#525252]">against {from.name}</div>
          <div className="border-t border-[#e0e0e0]">{byKind(changes).map(g => (
            <details key={g.kind} open={changes.length <= 8} className="group border-b border-[#e0e0e0]">
              <summary className="h-8 flex items-center gap-2 cursor-pointer"><ChevronRight aria-hidden className="h-4 w-4 group-open:rotate-90" /><span className="flex-1">{KIND_LABEL[g.kind] || g.kind}</span><span className="tabular-nums text-[#525252]">{g.items.length}</span></summary>
              <ul className="m-0 pb-2 pl-6 list-none space-y-1">{g.items.map(c => <li key={c.key} className="break-words">{c.name || c.key} <span className="text-[13px] text-[#525252]">{c.change === 'changed' ? `changed${c.fields?.length ? `: ${c.fields.join(', ')}` : ''}` : c.change}</span></li>)}</ul>
            </details>))}</div>
        </>}
    </section>
  );
}

const TONE: Record<Check['state'], [Tone, string]> = { fail: ['fail', 'Blocks'], wait: ['attn', 'Reading'], later: ['draft', 'On promote'], ok: ['pass', 'Passed'] };
/** What blocks first; what passes is one folded line. */
export function MoveChecks({ checks, projectId, promoters, action }: { checks: Check[]; projectId: string; promoters?: string; action?: React.ReactNode }) {
  const ok = checks.filter(c => c.state === 'ok'); const open = (['fail', 'wait', 'later'] as const).flatMap(s => checks.filter(c => c.state === s));
  const row = (c: Check) => (
    <li key={c.key} className="py-2 border-b border-[#e0e0e0] flex gap-3">
      <div className="flex-1 min-w-0 break-words">
        {c.product ? <Link href={`/p/${projectId}/go-live?product=${encodeURIComponent(c.product)}`} className="text-[#0f62fe] hover:underline">{c.text}</Link> : c.text}
        {c.detail && <div className="text-[13px] text-[#525252]">To fix by {c.detail}</div>}
      </div>
      <span className="shrink-0"><Status tone={TONE[c.state][0]}>{TONE[c.state][1]}</Status></span>
    </li>);
  return (
    <section>
      <div className="flex items-center gap-2"><h3 className={`${h3} flex-1`}>Checks</h3>{action}</div>
      <ul className="m-0 p-0 list-none border-t border-[#e0e0e0]">{open.map(row)}</ul>
      {ok.length > 0 && <details><summary className="h-8 flex items-center cursor-pointer text-[#0f62fe]">Passed, {ok.length}</summary><ul className="m-0 p-0 list-none border-t border-[#e0e0e0]">{ok.map(row)}</ul></details>}
      {promoters && <div className="mt-2 text-[13px] text-[#525252]">Promoted by {promoters}</div>}
    </section>
  );
}
