'use client';
// One product beside the system it replaces: how often both give the same answer, what differs, who is right, and running the kept
// requests again after a change is approved. The old system goes on deciding all the while.
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, downloadFile } from '@/lib/api';
import { NoView, notYours } from '@/components/layout/NoView';
import { Btn, DropZone, Input, Modal, Notice, PageHead, Panel, Table, Td, TextArea, fileToBase64, fmtTime } from '@/components/pipeline/ui';
import { BulkBar, CopyButton, Empty, OverflowMenu, SelectBox, Status, TabRow, WorkArea, useSelection } from '@/components/ui/frame';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { useCan } from '@/lib/perms';
import { useTerms } from '@/lib/terms';
import { type Diff, type Pattern, type Totals, VERDICTS, type Verdict, example, inFile, readTolerance, readWords, said, sayDiffs, sayPattern, share, show, wordsText } from '@/lib/beside';
import { BaselineDialog, MatchTables, type Rates, sayMoved, Steps } from './Match';

type Run = { startedAt: string; startedBy?: string; endedAt?: string | null; endedBy?: string | null; keepDays: number; baselineAt?: string | null; pairs: { theirs: string; ours: string; tolerance?: number; values?: Record<string, string> }[]; ignore: string[] };
type View = { run: Run | null; totals: Totals; days: ({ day: string } & Omit<Totals, 'open'>)[]; patterns: Pattern[]; fields: { field: string; n: number }[] } & Rates;
type Row = { id: string; key?: string | null; at: string; same: boolean; diffs: Diff[]; error?: string | null; verdict?: Verdict | null; note?: string | null; verdictBy?: string | null; verdictAt?: string | null; changes?: { field: string; was: any; now: any }[] };
const SHOW: [string, string][] = [['open', 'To look at'], ['tofix', 'To fix'], ['settled', 'Accepted'], ['failed', 'No decision'], ['same', 'Same'], ['all', 'All']], MOVED: [string, string] = ['moved', 'Old answer changed'];
const msg = (e: any) => (e ? String(e.message || e) : null);
const BACKEND = process.env.NEXT_PUBLIC_BACKEND_URL || '';

export default function BesidePage() {
  const { projectId, topicId } = useParams<{ projectId: string; topicId: string }>(); const at = `/shadow/topics/${topicId}`;
  const qc = useQueryClient(); const can = useCan({ projectId, topicId });
  const { data: topic, error: tErr } = useQuery({ queryKey: ['topic', topicId], queryFn: () => api.get<any>(`/platform/topics/${topicId}`) });
  const may = !!topic && can('products', 'edit', { product: topic.product });
  const [days, setDays] = useState(''); const [tab, setTab] = useState('open'); const [field, setField] = useState(''); const [page, setPage] = useState(0); const [open, setOpen] = useState('');
  const { data: v, error } = useQuery({ queryKey: ['beside', topicId, days], queryFn: () => api.get<View>(`${at}?days=${days}`), refetchInterval: 30_000 });
  const run = v?.run; const live = !!run && !run.endedAt; const t = v?.totals;
  const { data: list } = useQuery({ queryKey: ['beside-rows', topicId, days, tab, field, page], enabled: !!run, placeholderData: (x: any) => x, queryFn: () => api.get<{ total: number; page: number; size: number; rows: Row[] }>(`${at}/rows?days=${days}&show=${tab}&page=${page}${field ? `&field=${encodeURIComponent(field)}` : ''}`) });
  const sel = useSelection<string>(); const chosen = Array.from(sel.sel); const clear = sel.clear; useEffect(() => { clear(); }, [tab, field, page, days]); // eslint-disable-line react-hooks/exhaustive-deps
  // settling the last page leaves fewer pages than the one that is open
  const last = list ? Math.max(0, Math.ceil(list.total / list.size) - 1) : 0; useEffect(() => { if (list && page > last) setPage(last); }, [list, page, last]);
  // new requests come in by themselves: the list follows the numbers above it, but does not move while requests are being chosen
  const counts = t && [t.total, t.same, t.open, t.tofix, t.settled, t.failed, v?.moved].join(); const listed = useRef<string>(); const choosing = chosen.length > 0;
  useEffect(() => { if (!counts || choosing) return; if (listed.current && listed.current !== counts) qc.invalidateQueries({ queryKey: ['beside-rows', topicId] }); listed.current = counts; }, [counts, choosing, topicId, qc]);
  const refresh = () => { for (const k of ['beside', 'beside-rows', 'beside-row']) qc.invalidateQueries({ queryKey: [k, topicId] }); };
  const [form, setForm] = useState<'' | 'start' | 'set' | 'file' | 'address' | 'baseline' | 'end'>(''); const shut = () => setForm('');
  const start = useMutation({ mutationFn: (b: any) => (form === 'set' ? api.put(at, b) : api.post(`${at}/start`, b)), onSuccess: () => { shut(); refresh(); } });
  const end = useMutation({ mutationFn: () => api.post(`${at}/end`, {}), onSuccess: () => { shut(); refresh(); } });
  const [sent, setSent] = useState<{ all: number; kept: number; same: number; different: number; failed: number } | null>(null);
  const file = useMutation({ mutationFn: async (f: File) => { setSent(null); const { items } = await api.post<{ items: any[] }>(`${at}/file`, { base64: await fileToBase64(f), fileName: f.name }); const n = { all: items.length, kept: 0, same: 0, different: 0, failed: 0 }; setSent({ ...n });
    for (let i = 0; i < items.length; i += 200) { const part = items.slice(i, i + 200); const r: any = await api.post(`${at}/requests`, { items: part }).catch((e: any) => { if (e?.status === 400 && items.length > 1) e.message = inFile(String(e.message), i, part.length); throw e; }); for (const k of ['kept', 'same', 'different', 'failed'] as const) n[k] += r[k]; setSent({ ...n }); } return n; }, onSettled: refresh });
  // an upload goes on when its dialog is closed, and is still there when it is opened again
  const shutFile = () => { if (!file.isPending) { file.reset(); setSent(null); } shut(); };
  // 100 requests a call, so a long list neither times out nor hides how far it is
  const [ran, setRan] = useState<{ done: number; same: number; busy: boolean } | null>(null);
  const again = useMutation({ mutationFn: async (all: boolean) => { let after: string | null = null; const sum = { done: 0, same: 0 }; setRan({ ...sum, busy: true }); do { const r: { done: number; same: number; next: string | null } = await api.post(`${at}/again`, { all, ...(after && { after }) }); sum.done += r.done; sum.same += r.same; after = r.next; setRan({ ...sum, busy: !!after }); } while (after); return sum; }, onSettled: () => { setRan(x => x && { ...x, busy: false }); refresh(); } });
  const [ask, setAsk] = useState<{ verdict: Verdict; n: number; what: string; body: any } | null>(null); const [note, setNote] = useState('');
  const settle = useMutation({ mutationFn: (b: any) => api.post(`${at}/settle`, { days, ...b }), onSuccess: () => { setAsk(null); setNote(''); clear(); refresh(); } });
  const cases = useMutation({ mutationFn: (ids: string[]) => api.post<{ created: number; updated: number; kept?: string[] }>(`${at}/cases`, { ids }), onSuccess: () => { clear(); qc.invalidateQueries({ queryKey: ['topic-tests', topicId] }); } });
  const settleItems = (n: number, what: string, body: any) => VERDICTS.map(x => ({ label: x.label, onClick: () => { settle.reset(); setNote(''); setAsk({ verdict: x.value, n, what, body }); } }));
  const show1 = (k: string, f = '') => { setTab(k); setField(f); setPage(0); setOpen(''); };
  const [pulled, setPulled] = useState<string | null>(null); const pull = async () => { try { setPulled(null); await downloadFile(`${at}/differences.xlsx?days=${days}`, 'differences.xlsx'); } catch (e) { setPulled(msg(e)); } };

  if (notYours(tErr)) return <NoView says={notYours(tErr)!} />;
  // a failed look for news leaves the page, and what is being typed in a dialog, as it is
  if (error && !v) return <div className="page-pad"><PageHead title="Beside the old system" /><Notice kind="error">{msg(error)}</Notice></div>;
  if (!v || !topic) return null;
  const rows = list?.rows || [];
  const countOf = (k: string) => (!t ? undefined : ({ open: t.open, tofix: t.tofix, settled: t.settled, failed: t.failed, same: t.same, moved: v.moved, all: t.total } as Record<string, number | undefined>)[k]);
  return (
    <div className="page-pad">
      <PageHead title="Beside the old system"
        status={<><Link href={`/p/${projectId}/topics/${topicId}`} className="text-[14px] text-[#0f62fe] hover:underline">{topic.name}</Link>{run && <Status tone={live ? 'pass' : 'draft'}>{live ? `Running since ${fmtTime(run.startedAt)}` : `Ended ${fmtTime(run.endedAt)}`}</Status>}</>}
        primary={may && (live ? <Btn onClick={() => setForm('file')}>Upload old decisions</Btn> : <Btn onClick={() => { start.reset(); setForm('start'); }}>{run ? 'Start again' : 'Start'}</Btn>)}
        actions={run && may && t && t.total > t.same ? <Btn kind="tertiary" disabled={again.isPending} onClick={() => again.mutate(false)}>{again.isPending ? 'Running again' : 'Run differences again'}</Btn> : undefined}
        more={run ? [
          { label: 'Address for the old system', onClick: () => setForm('address') }, { label: 'Names and words', hidden: !may, onClick: () => { start.reset(); setForm('set'); } },
          { label: 'Run every request again', hidden: !may, disabled: again.isPending, onClick: () => again.mutate(true) }, { label: 'Download differences', onClick: pull }, { label: 'Set baseline', hidden: !may || !live, onClick: () => setForm('baseline') }, { label: 'End', danger: true, hidden: !may || !live, onClick: () => { end.reset(); setForm('end'); } },
        ] : undefined} />
      {error && <div className="mb-4" role="alert"><Notice kind="error">{msg(error)}</Notice></div>}
      {(again.error || pulled) && <div className="mb-4" role="alert"><Notice kind="error">{pulled || msg(again.error)}</Notice></div>}
      {ran && !again.error && <div className="mb-4" role="status"><Notice kind={ran.busy ? 'info' : 'success'}>{ran.busy ? `${ran.done.toLocaleString()} requests run again` : `${ran.done.toLocaleString()} requests run again with what is approved now. ${ran.same.toLocaleString()} give the same answer as the old system.`}</Notice></div>}
      {cases.data && <div className="mb-4" role="status"><Notice kind="success">{cases.data.created + cases.data.updated} test cases are kept with the product.{cases.data.kept?.length ? ` Personal data stays in them: ${cases.data.kept.join(', ')}.` : ''} <Link href={`/p/${projectId}/topics/${topicId}?step=cases`} className="text-[#0f62fe] hover:underline">Open Test</Link></Notice></div>}
      {cases.error && <div className="mb-4" role="alert"><Notice kind="error">{msg(cases.error)}</Notice></div>}

      {!run ? <Empty boxed>The old system goes on deciding. Send or upload its answers to see where XRules differs.</Empty>
      : <>
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 mb-4">
          {t && <div className="flex-1 min-w-[240px] text-[14px] text-[#161616] tabular-nums">{`${t.total.toLocaleString()} requests, ${share(t.same, t.total)} with the same answer`}</div>}
          <div className="flex items-center gap-2 text-[13px] text-[#525252]">Decided<div className="w-[200px]"><Dropdown label="Decided" value={days} onChange={d => { setDays(d); setPage(0); }} options={[['', 'At any time'], ['7', 'In the last 7 days'], ['30', 'In the last 30 days'], ['90', 'In the last 90 days']].map(([value, label]) => ({ value, label }))} /></div></div>
        </div>
        {t && t.total === 0 && !days ? <Panel title="Address for the old system"><Address topicId={topicId} projectId={projectId} topic={topic} /></Panel>
        : <WorkArea asideTitle="Request" asideKey={open} onClose={open ? () => setOpen('') : undefined} aside={open ? <RowDetail at={at} topicId={topicId} id={open} may={may} settleItems={settleItems} onCase={() => cases.mutate([open])} onClear={() => settle.mutate({ ids: [open], verdict: null })} /> : undefined} width={400}>
          <div className="space-y-6">
            {v.patterns.length > 0 && <section aria-label="What differs"><h2 className="m-0 mb-2 text-[16px] text-[#161616]">What differs</h2>
              <Table search={false} head={['Result', 'Old system', 'XRules', { label: 'Requests', right: true }, { label: 'To look at', right: true }, '']}>
                {v.patterns.slice(0, 20).map((p, i) => { const [a, b] = sayPattern(p); return <tr key={i}>
                  <Td><button type="button" className="text-[#0f62fe] hover:underline" onClick={() => show1('open', p.field)}>{p.field}</button></Td><Td className="!whitespace-normal break-words">{a}</Td><Td className="!whitespace-normal break-words">{b}</Td><Td className="text-right">{p.n.toLocaleString()}</Td><Td className="text-right">{p.open.toLocaleString()}</Td>
                  <Td className="!px-1 w-10">{may && p.alone > 0 && <OverflowMenu small label={`Who is right about ${p.field}: ${a}, ${b}`} items={settleItems(p.alone, `${p.field}: ${a} → ${b}`, { pattern: { field: p.field, side: p.side, theirs: p.theirs, ours: p.ours } })} />}</Td></tr>; })}
              </Table>
              {v.patterns.length > 20 && <div className="text-[13px] text-[#525252] mt-2">First 20 of {v.patterns.length === 100 ? 'more than 100' : v.patterns.length}. The download has all of them.</div>}
            </section>}
            <MatchTables rates={v} all={t ? t.total - t.failed : 0} projectId={projectId} onField={f => show1('open', f)} />
            <section aria-label="Requests">
              <div className="mb-6"><TabRow tabs={(run.baselineAt ? [...SHOW, MOVED] : SHOW).map(([key, label]) => ({ key, label, count: countOf(key) }))} tab={tab} onTab={k => show1(k, field)} /></div>
              {field && <div className="-mt-3 mb-3 text-[13px] text-[#525252]">{field} differs <button type="button" className="text-[#0f62fe] hover:underline ml-1" onClick={() => show1(tab)}>Show all</button></div>}
              <BulkBar count={chosen.length} onCancel={clear} actions={[...settleItems(chosen.length, `${chosen.length} requests`, { ids: chosen }), { label: 'Add to test cases', disabled: cases.isPending, onClick: () => cases.mutate(chosen) }]} />
              <Table search={false} head={[...(may && tab !== 'same' ? [{ label: '', width: '40px' }] : []), 'Request', tab === 'moved' ? 'Baseline → now' : 'Old system → XRules', 'Who is right']} empty={rows.length ? null : <Empty>{!list || list.total > 0 ? 'Loading' : tab === 'open' ? 'Nothing is left to look at' : 'None'}</Empty>}>
                {rows.map(r => <tr key={r.id} className={open === r.id ? 'bg-[#e8e8e8]' : 'hover:bg-[#f4f4f4]'}>
                  {may && tab !== 'same' && <td data-cell="pick" className="px-2 h-11 border-b border-[#e0e0e0]">{!r.same && <SelectBox checked={sel.has(r.id)} onChange={() => sel.toggle(r.id)} label={`Choose ${r.key || fmtTime(r.at)}`} />}</td>}
                  <td data-cell="title" className="px-4 py-2 h-11 border-b border-[#e0e0e0]"><button type="button" className="text-left text-[#0f62fe] hover:underline" onClick={() => setOpen(r.id)}>{r.key || 'No number'}</button><div className="text-[13px] text-[#525252]">{fmtTime(r.at)}</div></td>
                  <Td className="!whitespace-normal py-2 break-words">{tab === 'moved' ? sayMoved(r.changes) : r.error ? `No decision: ${r.error}` : r.same ? 'Same answer' : sayDiffs(r.diffs)}</Td><Td>{said(r.verdict) || (r.same ? '' : '—')}</Td></tr>)}
              </Table>
              {last > 0 && <div className="flex items-center gap-2 mt-2 text-[13px] text-[#525252]"><Btn kind="ghost" disabled={page === 0} onClick={() => setPage(p => p - 1)}>Previous</Btn>{(page * list!.size + 1).toLocaleString()}–{Math.min(list!.total, (page + 1) * list!.size).toLocaleString()} of {list!.total.toLocaleString()}<Btn kind="ghost" disabled={page >= last} onClick={() => setPage(p => p + 1)}>Next</Btn></div>}
            </section>
            <section aria-label="By day"><h2 className="m-0 mb-2 text-[16px] text-[#161616]">By day</h2>
              <Table search={false} head={['Day', { label: 'Requests', right: true }, { label: 'Same answer', right: true }, { label: 'To look at', right: true }, { label: 'To fix', right: true }, { label: 'Accepted', right: true }, { label: 'No decision', right: true }]}>
                {[...v.days].reverse().slice(0, 31).map(d => <tr key={d.day}><Td>{d.day}</Td>{[d.total.toLocaleString(), share(d.same, d.total), d.total - d.same - d.settled - d.tofix, d.tofix, d.settled, d.failed].map((x, i) => <Td key={i} className="text-right">{x}</Td>)}</tr>)}
              </Table>
            </section>
          </div>
        </WorkArea>}
      </>}

      {(form === 'start' || form === 'set') && <Setup title={form === 'set' ? 'Names and words' : 'Run beside the old system'} run={run || null} busy={start.isPending} error={msg(start.error)} submit={form === 'set' ? 'Save' : 'Start'} onClose={shut} onSave={b => start.mutate(b)} />}
      {form === 'file' && <Modal title="Upload old decisions" onClose={shutFile} error={msg(file.error)}>
        <DropZone accept=".xlsx,.csv,.json" onFile={f => { if (!file.isPending) file.mutate(f); }} label={file.isPending ? (sent ? `${sent.kept.toLocaleString()} of ${sent.all.toLocaleString()} requests answered` : 'Reading the file') : 'Drop an Excel, CSV or JSON file here, or click to choose'} />
        <p className="m-0 text-[14px] text-[#525252]">One row for each request: its number under Case, when it was decided under Decided, the data it was decided on, and what the old system answered under titles that start with Expected, such as Expected limit.</p>
        {sent && !file.isPending && <Notice kind={sent.kept < sent.all || sent.different + sent.failed ? 'warning' : 'success'}>{sent.kept < sent.all ? `Stopped after ${sent.kept.toLocaleString()} of ${sent.all.toLocaleString()}` : sent.kept.toLocaleString()} requests: {sent.same.toLocaleString()} the same, {sent.different.toLocaleString()} different{sent.failed ? `, ${sent.failed.toLocaleString()} without a decision` : ''}</Notice>}
      </Modal>}
      {form === 'address' && <Modal title="Address for the old system" wide onClose={shut}><Address topicId={topicId} projectId={projectId} topic={topic} /></Modal>}
      {form === 'baseline' && <BaselineDialog at={at} onClose={shut} onDone={() => { shut(); refresh(); }} />}
      {form === 'end' && <Modal title="End running beside the old system" onClose={shut} onSubmit={() => end.mutate()} submitLabel="End" danger submitDisabled={end.isPending} error={msg(end.error)}><p className="m-0 text-[14px]">New requests are refused. What was compared stays for {run?.keepDays} days after it came in, and you can start again.</p></Modal>}
      {ask && <Modal title={VERDICTS.find(x => x.value === ask.verdict)!.label} onClose={() => setAsk(null)} onSubmit={() => settle.mutate({ ...ask.body, verdict: ask.verdict, note })} submitLabel="Save" submitDisabled={settle.isPending} error={msg(settle.error)}>
        <p className="m-0 text-[14px]">{ask.what}{ask.body.pattern ? `. This counts for the ${ask.n.toLocaleString()} open requests with no other difference.` : ''}</p>
        <TextArea id="bs-note" label="Why" mono={false} rows={4} value={note} onChange={setNote} />
      </Modal>}
    </div>
  );
}

function RowDetail({ at, topicId, id, may, settleItems, onCase, onClear }: { at: string; topicId: string; id: string; may: boolean; settleItems: (n: number, what: string, body: any) => { label: string; onClick: () => void }[]; onCase: () => void; onClear: () => void }) {
  const { data: x, error } = useQuery({ queryKey: ['beside-row', topicId, id], queryFn: () => api.get<Row & { input: any; inputHidden: boolean; theirs: any; ours: any; ms?: number; comparedAt: string }>(`${at}/rows/${id}`) });
  if (error) return <Notice kind="error">{msg(error)}</Notice>; if (!x) return null;
  const line = (k: string, v: any) => <div key={k} className="flex justify-between gap-4 py-1 border-b border-[#e0e0e0]"><span className="text-[#525252] break-all">{k}</span><span className="text-right break-all">{show(v)}</span></div>;
  const flat = (o: any, p = ''): [string, any][] => Object.entries(o || {}).flatMap(([k, v]) => (v && typeof v === 'object' && !Array.isArray(v) ? flat(v, `${p}${k}.`) : [[p + k, v] as [string, any]]));
  return (
    <div className="space-y-5 text-[14px]">
      <div><div className="text-[16px] break-all">{x.key || 'No number'}</div><div className="text-[13px] text-[#525252]">Decided {fmtTime(x.at)} · compared {fmtTime(x.comparedAt)}</div></div>
      {x.error ? <Notice kind="error">{x.error}</Notice> : x.same ? <div>Both give the same answer.</div>
        : <table className="w-full"><thead><tr className="text-left text-[13px] text-[#525252]"><th className="font-normal py-1.5 pr-2">Result</th><th className="font-normal py-1.5 pr-2">Old system</th><th className="font-normal py-1.5">XRules</th></tr></thead><tbody>{x.diffs.map(d => <tr key={d.field} className="border-t border-[#e0e0e0] align-top"><td className="py-1.5 pr-2 break-all">{d.field}</td><td className="py-1.5 pr-2 break-all">{show(d.theirs)}</td><td className="py-1.5 break-all font-semibold">{show(d.ours)}</td></tr>)}</tbody></table>}
      {x.verdict && <div><b className="font-semibold">{said(x.verdict)}</b>{x.note ? `: ${x.note}` : ''}<div className="text-[13px] text-[#525252]">{x.verdictBy}, {fmtTime(x.verdictAt)}</div></div>}
      {may && !x.same && <div className="flex flex-col items-start">{settleItems(1, x.key || 'This request', { ids: [x.id] }).map(i => <Btn key={i.label} kind="ghost" onClick={i.onClick}>{i.label}</Btn>)}{!x.inputHidden && <Btn kind="ghost" onClick={onCase}>Add to test cases</Btn>}{x.verdict && <Btn kind="ghost" onClick={onClear}>Take back who is right</Btn>}</div>}
      <div><div className="mb-1 font-semibold">Data</div>{x.inputHidden ? <span className="text-[#525252]">You may not see the data of requests.</span> : flat(x.input).map(([k, v]) => line(k, v))}</div>
      <div><div className="mb-1 font-semibold">Answer of the old system</div>{flat(x.theirs).map(([k, v]) => line(k, v))}</div>
      {!x.inputHidden && <Steps key={x.id} at={at} id={x.id} />}
    </div>
  );
}

function Address({ topicId, projectId, topic }: { topicId: string; projectId: string; topic: any }) {
  const { terms } = useTerms(projectId); const base = BACKEND.startsWith('http') ? BACKEND : `${typeof window === 'undefined' ? '' : window.location.origin}${BACKEND}`; const url = `${base}/api/v1/topics/${topicId}/shadow`;
  const asked = new Set<string>(), given = new Set<string>(); for (const d of topic?.decisions || []) { for (const c of d.definition?.inputs || []) asked.add(c.name || c.id); for (const c of d.definition?.outputs || []) given.add(c.name || c.id); }
  const body = example(terms.filter(t => !given.has(t.path) && (!asked.size || asked.has(t.path))), Array.from(given));
  return (
    <div className="space-y-4 text-[14px]">
      <div><div className="text-[12px] text-[#525252] mb-1">After each decision the old system sends</div><div className="flex items-center gap-1 bg-[#f4f4f4] pl-3"><code className="font-mono text-[13px] break-all flex-1 py-2">POST {url}</code><CopyButton value={url} label="Copy the address" /></div></div>
      <div className="flex items-center gap-1 bg-[#f4f4f4] pl-3"><code className="font-mono text-[13px] flex-1 py-2">X-API-Key: your key</code><Link href="/settings/api-keys" className="px-3 text-[#0f62fe] hover:underline">API keys</Link></div>
      <div className="relative"><pre className="m-0 bg-[#f4f4f4] p-3 font-mono text-[13px] overflow-x-auto">{body}</pre><span className="absolute right-0 top-0"><CopyButton value={body} label="Copy the example" /></span></div>
      <div className="text-[#525252]">key: the number the old system knows the request by. at: when it decided. Up to 500 items in one call.</div>
    </div>
  );
}

/** Where the two systems use other names or other words for the same thing. */
function Setup({ title, run, busy, error, submit, onClose, onSave }: { title: string; run: Run | null; busy: boolean; error: string | null; submit: string; onClose: () => void; onSave: (b: any) => void }) {
  type P = { theirs: string; ours: string; tolerance: string; values: string; was?: Record<string, string> }; const none: P = { theirs: '', ours: '', tolerance: '', values: '' };
  const [ps, setPs] = useState<P[]>([...(run?.pairs || []).map(p => ({ theirs: p.theirs, ours: p.ours, tolerance: p.tolerance ? String(p.tolerance) : '', values: wordsText(p.values), was: p.values })), none]);
  const [ignore, setIgnore] = useState((run?.ignore || []).join(', ')); const [keep, setKeep] = useState(String(run?.keepDays || 90));
  // an empty line is always there for the next name
  const put = (i: number, k: keyof P, v: string) => setPs(xs => { const n = xs.map((x, j) => (j === i ? { ...x, [k]: v } : x)); return n[n.length - 1].theirs ? [...n, none] : n; });
  // words nobody touched go back as they were kept: not everything that is kept can be written on one line
  const wordsOf = (p: P) => (p.was && p.values === wordsText(p.was) ? p.was : readWords(p.values));
  const amiss = (p: P, i: number) => (!p.theirs.trim() ? ([p.ours, p.tolerance, p.values].some(x => x.trim()) ? `Line ${i + 1} has no name of the old system` : null)
    : readTolerance(p.tolerance) === null ? `${p.theirs.trim()}: "${p.tolerance.trim()}" is not a number of 0 or more` : !wordsOf(p) ? `${p.theirs.trim()}: write the words as A = Approve, D = Decline` : null);
  const [wrong, setWrong] = useState<string | null>(null);
  const save = () => {
    const no = ps.map(amiss).find(Boolean) || null; setWrong(no); if (no) return;
    onSave({ pairs: ps.filter(p => p.theirs.trim()).map(p => ({ theirs: p.theirs, ours: p.ours || p.theirs, tolerance: readTolerance(p.tolerance) || undefined, values: wordsOf(p) })), ignore: ignore.split(',').map(x => x.trim()).filter(Boolean), keepDays: Number(keep) });
  };
  return (
    <Modal title={title} wide onClose={onClose} submitLabel={submit} submitDisabled={busy} error={wrong || error} onSubmit={save}>
      <div><div className="text-[14px] mb-2">Results with another name or other words in the old system. The rest is compared by name.</div>
        <div className="grid grid-cols-[1fr_1fr_90px_1.4fr] gap-2 text-[12px] text-[#525252] mb-1"><span>Old system</span><span>XRules</span><span>Up to ± is same</span><span>Words</span></div>
        {ps.map((p, i) => <div key={i} className="grid grid-cols-[1fr_1fr_90px_1.4fr] gap-2 mb-2">
          <Input id={`bs-t${i}`} value={p.theirs} onChange={(x: string) => put(i, 'theirs', x)} placeholder="RESULT_CD" /><Input id={`bs-o${i}`} value={p.ours} onChange={(x: string) => put(i, 'ours', x)} placeholder="decision" /><Input id={`bs-n${i}`} value={p.tolerance} onChange={(x: string) => put(i, 'tolerance', x)} placeholder="0" /><Input id={`bs-v${i}`} value={p.values} onChange={(x: string) => put(i, 'values', x)} placeholder="A = Approve, D = Decline" />
        </div>)}
      </div>
      <Input id="bs-ignore" label="Results not to compare" value={ignore} onChange={setIgnore} placeholder="response_time, batch_no" />
      <Input id="bs-keep" label="Days to keep the requests" value={keep} onChange={setKeep} className="w-40" />
    </Modal>
  );
}
