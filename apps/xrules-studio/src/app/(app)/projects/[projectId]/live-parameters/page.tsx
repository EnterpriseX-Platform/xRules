'use client';
// Live settings: settings marked tunable can be changed on a live system by people who may tune them:
// change → impact (topic tests now and with the new values) → approval → effective at a date and time → audit.
// One row per setting and product: its value, where that came from and who may change it.
import { NotPerformed } from '@/components/simulation/NotPerformed';
import { useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronRight } from 'lucide-react';
import { api, projectsApi } from '@/lib/api';
import { PageHead, Btn, Input, Modal, Notice, Table, Tag, Td, fmtTime } from '@/components/pipeline/ui';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { Empty, WorkArea } from '@/components/ui/frame';
import { dayWord } from '@/lib/when-words';
import { settingSource, sourceText } from '@/lib/setting-source';
import { showValue } from '@/lib/product-test';
import { usePerms, useCan } from '@/lib/perms';
import { DateTimeField } from '@/components/ui/DateTimeField';

const key = (id: string, p: string) => `${id}|${p}`;
const stateOf = (r: any): [tone: 'green' | 'blue' | 'orange' | 'red' | 'gray', word: string, since?: string] => r.status === 'APPROVED' ? (r.snapshot?.applied ? ['green', 'Live', `since ${fmtTime(r.snapshot.appliedAt)}`] : ['blue', 'Approved', r.snapshot?.waited ? `waits for the freeze that ends on ${dayWord(r.snapshot.waited.until)}` : `live at ${fmtTime(r.snapshot?.effectiveAt)}`])
  : r.status === 'PENDING' ? ['orange', 'Waiting for approval'] : r.status === 'REJECTED' ? ['red', 'Rejected'] : ['gray', 'Withdrawn'];
const cell = '!whitespace-normal break-words py-2 leading-5'; const small = 'text-[12.5px] leading-[18px] text-[#525252]';

const changesOf = (cs: any): string[] => (cs || []).map((c: any) => `${c.name}, ${c.product}: ${String(c.from ?? '—')} to ${String(c.to)}`);

export default function LiveParametersPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const perms = usePerms(); const can = useCan({ projectId }); const mayPropose = (product: string) => can('live_params', 'propose', { product }); const qc = useQueryClient();
  const { data, error } = useQuery({ queryKey: ['live-params', projectId], queryFn: () => api.get<any>(`/platform/live-params?project_id=${projectId}`) });
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [when, setWhen] = useState(''); const [noWhen, setNoWhen] = useState(false);
  const [note, setNote] = useState('');
  const [only, setOnly] = useState('');
  const [marking, setMarking] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const inv = () => qc.invalidateQueries({ queryKey: ['live-params', projectId] });

  const products: string[] = data?.products || [];
  const rows: any[] = data?.rows || [];
  const tunable = rows.filter(r => r.tunable);
  const changes = Object.entries(edits).map(([k, to]) => { const [settingId, product] = k.split('|'); return { settingId, product, to }; })
    .filter(c => { const r = rows.find(x => x.id === c.settingId); return r && String(r.values?.[c.product] ?? '') !== String(c.to).trim() && String(c.to).trim() !== ''; });

  const impact = useMutation({ meta: { silent: true }, mutationFn: () => api.post<any>('/platform/live-params/impact', { projectId, changes }) });
  const request = useMutation({ meta: { silent: true }, mutationFn: () => api.post('/platform/live-params/request', { projectId, changes, note, effectiveAt: when ? new Date(when).toISOString() : undefined }),
    onSuccess: () => { setMsg('Sent for approval'); setEdits({}); setNote(''); setWhen(''); impact.reset(); inv(); } });
  const mark = useMutation({ meta: { silent: true }, mutationFn: (v: { id: string; tunable: boolean }) => api.post('/platform/live-params/tunable', { projectId, ids: [v.id], tunable: v.tunable }), onSuccess: inv });

  const im = impact.data;

  const at = useSearchParams(); const router = useRouter(); const tab = ['requests', 'history'].includes(at?.get('tab') || '') ? at!.get('tab')! : 'values';
  const waiting = (data?.requests || []).filter((r: any) => r.status === 'PENDING').length;
  const proposes = tunable.length > 0 && products.some(p => mayPropose(p));
  const cells = tunable.flatMap(r => products.filter(p => !only || p === only).map(p => ({ r, p })));
  // the teams that ask for a change of a product's live settings, for whoever may not
  const { data: access } = useQuery({ queryKey: ['access'], queryFn: () => api.get<any>('/tenant/access'), retry: false });
  const { data: project } = useQuery({ queryKey: ['project', projectId], queryFn: () => projectsApi.get(projectId), staleTime: 60_000 });
  const whoMay = (p: string): string => { if (mayPropose(p)) return 'You, with approval'; if (!access?.enabled) return 'Not you';
    return ((access.teams || []) as any[]).filter(t => (t.rights?.live_params || []).includes('propose') && (!t.products?.length || t.products.includes(p)) && (!t.projects?.length || t.projects.includes(project?.id || projectId))).map(t => t.name).join(', ') || 'No team yet'; };
  const whatOf = (a: any): string => changesOf(a.details?.changes).join('; ') || (a.details?.ids || []).map((x: string) => rows.find(r => r.id === x)?.name).filter(Boolean).join(', ');
  /** who, when and through what the value came; the approval opens from it */
  const source = (r: any, p: string) => { const x = settingSource(r, p, { requests: data?.requests, history: data?.history }); if (!x) return null;
    const text = <><span className="block">{sourceText(x)}</span><span className={`block ${small}`}>{fmtTime(x.at)}</span></>; const full = `${sourceText(x)}${x.by && x.kind !== 'typed' ? `, asked by ${x.by}` : ''}, ${fmtTime(x.at)}`;
    return x.requestId ? <Link title={full} className="block text-[#0f62fe] hover:underline" href={`/p/${projectId}/approvals?review=${x.requestId}`}>{text}</Link> : <span title={full}>{text}</span>; };

  return (
    <div className="page-pad">
      <PageHead title="Live settings" status={data?.environment && <span className="text-[14px] text-[#525252]">{data.environment}</span>}
        tab={tab} onTab={k => router.replace(`/p/${projectId}/live-parameters${k === 'values' ? '' : `?tab=${k}`}`, { scroll: false })}
        tabs={[{ key: 'values', label: 'Values' }, { key: 'requests', label: 'Requests', count: waiting || undefined }, { key: 'history', label: 'History' }]}
        more={perms.admin ? [{ label: 'Choose live settings', onClick: () => setMarking(true) }] : undefined}
        actions={proposes && tab === 'values' && !changes.length && <span id="lp-first" className="text-[13px] text-[#525252]">Change a value first</span>}
        primary={proposes && tab === 'values' && <Btn onClick={() => request.mutate()} disabled={!changes.length || noWhen || request.isPending} aria-describedby={changes.length ? undefined : 'lp-first'}>{request.isPending ? 'Sending' : 'Ask to change'}</Btn>} />
      {error && <div className="mb-4"><Notice kind="error">{(error as Error).message}</Notice></div>}
      {msg && <div role="status" className="mb-3 text-[14px] text-[#198038]">{msg}</div>}

      {marking && (
        <Modal title="Choose live settings" wide onClose={() => setMarking(false)} onSubmit={() => setMarking(false)} submitLabel="Done" error={mark.error ? String((mark.error as any).message) : null}>
          <div className="grid gap-2 sm:grid-cols-2">
            {rows.map(r => <label key={r.id} className="flex items-center gap-2 text-[14px] cursor-pointer"><input type="checkbox" className="h-4 w-4 accent-[#161616]" checked={!!r.tunable} onChange={e => mark.mutate({ id: r.id, tunable: e.target.checked })} />{r.name}</label>)}
            {!rows.length && <div className="text-[14px] text-[#525252]">No settings yet. <Link className="text-[#0f62fe] hover:underline" href={`/p/${projectId}/product-settings`}>Open product settings</Link></div>}
          </div>
        </Modal>
      )}

      {tab === 'values' && <WorkArea width={400} asideTitle={`${changes.length} change${changes.length === 1 ? '' : 's'}`} aside={changes.length > 0 && (
        <div className="space-y-4 text-[14px]">
          <ul className="m-0 p-0 list-none">{changes.map(c => { const r = rows.find(x => x.id === c.settingId); return <li key={key(c.settingId, c.product)} className="py-2 border-b border-[#e0e0e0]">{r?.name}, {c.product}<div className="tabular-nums"><span className="text-[#525252]">{String(r?.values?.[c.product] ?? '—')} to</span> {c.to}</div></li>; })}</ul>
          <Input id="lp-note" label="Why" value={note} onChange={setNote} />
          <details className="group" open={!!when || undefined}><summary className="h-8 flex items-center gap-2 cursor-pointer text-[#0f62fe]"><ChevronRight aria-hidden className="h-4 w-4 group-open:rotate-90" />More options</summary>
            <div className="mt-2"><label htmlFor="lp-when" className="block text-[12px] text-[#525252] mb-1.5">Live from (empty: as soon as it is approved)</label><DateTimeField id="lp-when" value={when} onChange={setWhen} onBad={setNoWhen} /></div></details>
          <div className="flex gap-2"><Btn kind="tertiary" onClick={() => impact.mutate()} disabled={impact.isPending}>{impact.isPending ? 'Running the cases' : 'See the effect'}</Btn>
            <Btn kind="ghost" onClick={() => { setEdits({}); impact.reset(); }}>Discard</Btn></div>
          {(impact.error || request.error) && <div className="text-[#da1e28]">{String(((impact.error || request.error) as any).message)}</div>}
          {im && <div>
            <NotPerformed of={im.notPerformed} className="mb-2" />
            <div className="mb-2">{im.topics.length ? `${im.regressions} case${im.regressions === 1 ? '' : 's'} that pass${im.regressions === 1 ? 'es' : ''} now would fail` : 'No case of a product reads these values'}</div>
            {im.topics.map((t: any) => (
              <div key={t.topic} className="mb-3">
                <div className="font-semibold">{t.topic}{t.product && t.product !== t.topic ? ` · ${t.product}` : ''}: {t.passedBefore} to {t.passedAfter} of {t.total} pass</div>
                {t.changed.map((c: any) => <div key={c.name} className="text-[13px] break-words"><span className={c.before && !c.after ? 'text-[#da1e28]' : ''}>{c.name}</span> · {showValue(c.resultBefore)} to {showValue(c.resultAfter)}</div>)}
              </div>))}
          </div>}
        </div>)}>
        {products.length > 1 && tunable.length > 0 && <div className="mb-4 w-full max-w-[280px]"><label htmlFor="lp-product" className="sr-only">Product</label><Dropdown id="lp-product" value={only} onChange={setOnly} options={[{ value: '', label: 'All products' }, ...products.map(p => ({ value: p, label: p }))]} /></div>}
        {!data ? !error && <div className="h-64 bg-white" aria-busy="true" /> : (
          <Table head={['Setting', { label: 'Value', width: '180px' }, { label: 'Comes from', width: '26%' }, { label: 'Who may change it', width: '20%' }]}
            empty={cells.length ? null : <Empty action={rows.length ? perms.admin && <Btn kind="tertiary" onClick={() => setMarking(true)}>Choose live settings</Btn> : <Link className="h-9 rounded px-3.5 inline-flex items-center text-[13px] whitespace-nowrap border border-[#c6c6c6] bg-white text-[#0f62fe] hover:bg-[#f4f4f4] hover:no-underline" href={`/p/${projectId}/product-settings`}>Open product settings</Link>}>{rows.length ? `No live settings yet${perms.admin ? '' : ': an administrator chooses them'}` : 'No settings yet'}</Empty>}>
            {cells.map(({ r, p }) => { const k = key(r.id, p); const now = r.values?.[p]; const changed = changes.some(c => c.settingId === r.id && c.product === p); return (
              <tr key={k}>
                <Td className={cell}><span className="font-semibold">{r.name}</span><div className={small}>{p}</div></Td>
                <Td className="py-2">{mayPropose(p)
                  ? <><input aria-label={`${r.name} ${p}`} className="input w-full tabular-nums" placeholder="—" value={String(edits[k] ?? now ?? '')} onChange={e => { setMsg(null); setEdits({ ...edits, [k]: e.target.value }); }} />{changed && <div className={`mt-1 ${small}`}>now {String(now ?? '—')}</div>}</>
                  : <span className="tabular-nums">{String(now ?? '—')}</span>}</Td>
                <Td className={cell}>{source(r, p) || '—'}</Td>
                <Td className={cell}>{whoMay(p)}</Td>
              </tr>); })}
          </Table>)}
      </WorkArea>}

      {tab === 'requests' && <Table head={['Change', { label: 'State', width: '190px' }, { label: 'Asked by', width: '22%' }, { label: 'Decided by', width: '18%' }]} empty={!data || data.requests?.length ? null : <Empty>No requests yet</Empty>}>
        {[...(data?.requests || [])].sort((a: any, b: any) => Number(b.status === 'PENDING') - Number(a.status === 'PENDING')).map((r: any) => { const [tone, word, since] = stateOf(r); return (
          <tr key={r.id}>
            <Td className={cell}>{changesOf(r.snapshot?.changes).map((c, i) => <div key={i}>{c}</div>)}{r.note && <div className={small}>{r.note}</div>}
              <Link className="text-[13px] text-[#0f62fe] hover:underline" href={`/p/${projectId}/approvals?review=${r.id}`}>{r.status === 'PENDING' && can('live_params', 'approve') ? 'Review' : 'Open request'}</Link></Td>
            <Td className={cell}><Tag tone={tone}>{word}</Tag>{since && <div className={small}>{since}</div>}</Td>
            <Td className={cell}>{r.submittedBy}<div className={small}>{fmtTime(r.createdAt)}</div></Td>
            <Td className={cell}>{r.reviewedBy || (r.status === 'PENDING' ? 'Nobody yet' : '—')}</Td>
          </tr>); })}
      </Table>}

      {tab === 'history' && <Table head={['Change', { label: 'What', width: '190px' }, { label: 'By', width: '22%' }, { label: 'When', width: '180px' }]} empty={!data || data.audit?.length ? null : <Empty>Nothing has changed yet</Empty>}>
        {(data?.audit || []).map((a: any, i: number) => <tr key={i}><Td className={cell}>{whatOf(a) || '—'}</Td><Td className={cell}>{a.action === 'live_param.apply' ? 'Went live' : a.action === 'live_param.request' ? 'Asked for' : a.action === 'live_param.waits' ? 'Waits for the end of a freeze' : a.action === 'live_param.tunable' ? (a.details?.tunable ? 'Made a live setting' : 'No longer a live setting') : 'Changed'}</Td>
          <Td className={cell}>{a.by || a.details?.approvedBy || '—'}</Td><Td>{fmtTime(a.at)}</Td></tr>)}
      </Table>}
    </div>
  );
}
