'use client';
// Ready to go live? Every check of every artifact in a product release, each owned by a team.
// Submit stays off while a blocking check fails, and says which team must fix it.
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { Btn, Input, Notice, fmtTime } from '@/components/pipeline/ui';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { useCan } from '@/lib/perms';

const KIND: Record<string, string> = { topic: 'Product rules', scorecard: 'Scorecard', api: 'Decision API' };

function Mark({ ok, blocking }: { ok: boolean; blocking?: boolean }) {
  return <span className={`inline-block w-5 font-semibold ${ok ? 'text-[#198038]' : blocking === false ? 'text-[#8a3800]' : 'text-[#da1e28]'}`} aria-label={ok ? 'passed' : 'failed'}>{ok ? '✓' : '✗'}</span>;
}

export default function GoLivePage() {
  const { projectId } = useParams<{ projectId: string }>();
  const search = useSearchParams();
  const qc = useQueryClient();
  const { data: topics = [] } = useQuery({ queryKey: ['topics', projectId], queryFn: () => api.get<any[]>(`/platform/topics?project_id=${projectId}`) });
  const products = useMemo(() => Array.from(new Set((topics as any[]).map(t => t.product).filter(Boolean))) as string[], [topics]);
  const [picked, setPicked] = useState(search.get('product') || '');
  const product = picked || products[0] || '';
  const qk = ['gate', projectId, product];
  const { data: g, error: loadErr } = useQuery({ queryKey: qk, queryFn: () => api.get<any>(`/platform/gate?project_id=${projectId}&product=${encodeURIComponent(product)}`), enabled: !!product,
    refetchInterval: (q: any) => (q.state.data?.running ? 3000 : false) });
  const set = (d: any) => qc.setQueryData(qk, d);
  const run = useMutation({ mutationFn: (all: boolean) => api.post<any>('/platform/gate/run', { projectId, product, all }), onSuccess: set });
  const record = useMutation({ mutationFn: (b: any) => api.post<any>('/platform/gate/record', { projectId, product, ...b }), onSuccess: (d: any) => { set(d); setForm(null); } });
  const submit = useMutation({ mutationFn: () => api.post<any>('/platform/gate/submit', { projectId, product }), onSuccess: () => qc.invalidateQueries({ queryKey: qk }) });
  const maySubmit = useCan({ projectId })('products', 'submit', { product });
  const [team, setTeam] = useState('');
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [form, setForm] = useState<null | 'loadtest' | 'drill'>(null);
  const [lt, setLt] = useState({ rate: '40', duration: '3m', p95: '', errorRate: '0', link: '' });
  const [note, setNote] = useState('');

  const results: any[] = g?.results || [];
  // team order is the organization's own (Settings › Teams), not a fixed list
  const { data: accessCfg } = useQuery({ queryKey: ['access'], queryFn: () => api.get<any>('/tenant/access'), retry: false });
  const teamOrder: string[] = Array.from(new Set([...(((accessCfg as any)?.teams || []) as any[]).map((t: any) => t.name)]));
  const teams = teamOrder.filter(t => results.some(r => r.team === t));
  const shown = results.filter(r => !team || r.team === team);
  const byArtifact = (g?.artifacts || []).map((a: any) => ({ a, suites: shown.filter(r => r.artifact === a.id) })).filter((x: any) => x.suites.length);
  const mine: string[] = g?.myTeams || [];
  const busy = run.isPending || record.isPending || !!g?.running;
  const err = (loadErr || run.error || record.error || submit.error || (g?.runError ? { message: g.runError } : null)) as any;
  const blockedBy = teamOrder.filter(t => (g?.teams || []).includes(t));

  return (
    <div className="page-pad max-w-[1280px]">
      <h1 className="text-[28px] leading-9 text-[#161616]">Ready to go live?</h1>
      <div className="flex flex-wrap items-end gap-4 mt-4 mb-4">
        <div className="w-[280px]"><div className="text-[12px] text-[#525252] mb-1.5">Product release</div>
          <Dropdown id="gl-product" value={product} onChange={setPicked} options={products.map(p => ({ value: p, label: p }))} /></div>
        <div className="w-[240px]"><div className="text-[12px] text-[#525252] mb-1.5">Team</div>
          <Dropdown id="gl-team" value={team} onChange={setTeam} options={[{ value: '', label: 'All teams' }, ...teams.map(t => ({ value: t, label: t }))]} /></div>
        <div className="flex gap-2 ml-auto">
          <Btn kind="tertiary" disabled={!product || busy} onClick={() => run.mutate(false)}>{busy && g?.running ? 'Checking…' : g?.lastRun ? 'Check what changed' : 'Run all checks'}</Btn>
          {g?.lastRun && <Btn kind="ghost" disabled={busy} onClick={() => run.mutate(true)}>Run everything again</Btn>}
        </div>
      </div>
      {err && <div className="mb-4"><Notice kind="error">{String(err.message || err)}</Notice></div>}

      {g && (
        <div className="bg-white mb-4 px-4 py-4 flex flex-wrap items-center gap-x-8 gap-y-3">
          <div>
            <div className={`text-[20px] ${g.ready && !g.stale ? 'text-[#198038]' : 'text-[#da1e28]'}`}>{!g.lastRun ? 'Not checked yet' : g.ready ? (g.stale ? 'Ready when re-checked: something changed' : 'Ready to go live') : 'Not ready'}</div>
            <div className="text-[13px] text-[#525252] mt-1">{g.lastRun ? `${g.passed} of ${g.checks} checks pass · ${g.blockingFailed} blocking failing · last run ${fmtTime(g.lastRun.at)} by ${g.lastRun.by}${g.lastRun.rerun?.length ? ` · re-checked: ${g.lastRun.rerun.join(', ')}` : g.stale ? '' : ' · nothing changed, results kept'}` : ''}</div>
            {blockedBy.length > 0 && <div className="text-[14px] mt-2">To fix: {blockedBy.map((t, i) => <span key={t}>{i ? ', ' : ''}<button type="button" className="text-[#0f62fe] hover:underline" onClick={() => setTeam(t)}>{t} ({results.filter(r => r.team === t && r.blocking && !r.ok).length})</button></span>)}</div>}
            {g.stale && g.lastRun && <div className="text-[14px] mt-2 text-[#8a3800]">Changed since the last run: {(g.artifacts || []).filter((a: any) => a.changed).map((a: any) => a.name).join(', ')}</div>}
          </div>
          <div className="ml-auto flex items-center gap-3">
            {g.submitted && <span className="text-[13px] text-[#525252]">Submitted {fmtTime(g.submitted)}</span>}
            {maySubmit && <Btn disabled={!g.ready || g.stale || submit.isPending} onClick={() => submit.mutate()} title={!g.ready ? `Blocked: ${blockedBy.join(', ')} must fix their checks` : g.stale ? 'Run the checks again first' : undefined}>Submit release</Btn>}
            <Link className="text-[14px] text-[#0f62fe] hover:underline" href={`/p/${projectId}/releases`}>Releases</Link>
          </div>
        </div>
      )}
      {submit.isSuccess && <div className="mb-4"><Notice kind="success">Release submitted with every blocking check passing.</Notice></div>}

      {byArtifact.map(({ a, suites }: any) => (
        <div key={a.id} className="bg-white mb-4">
          <div className="h-12 px-4 flex items-center gap-3 border-b border-[#e0e0e0]">
            <span className="text-[13px] text-[#525252]">{KIND[a.type] || a.type}</span>
            <span className="text-[16px]">{a.name}</span>
            {a.pin != null && <span className="text-[13px] text-[#525252]">pinned v{a.pin}</span>}
            {a.type === 'scorecard' && <Link href={`/p/${projectId}/scorecards?id=${a.id}`} className="text-[13px] text-[#0f62fe] hover:underline">Contract</Link>}
            {a.changed && <span className="text-[13px] text-[#8a3800]">changed since last run</span>}
          </div>
          <table className="w-full text-[14px]">
            <thead><tr className="bg-[#f4f4f4] text-left"><th className="px-4 h-10 font-semibold w-[44px]"></th><th className="px-4 font-semibold">Check</th><th className="px-4 font-semibold w-[190px]">Team</th><th className="px-4 font-semibold w-[130px] whitespace-nowrap">Blocks release</th><th className="px-4 font-semibold w-[200px] text-right">Action</th></tr></thead>
            <tbody>
              {suites.map((s: any) => {
                const k = s.key; const isOpen = open[k] ?? !s.ok;
                return [
                  <tr key={k} className="border-t border-[#e0e0e0] cursor-pointer hover:bg-[#f4f4f4]" onClick={() => setOpen(o => ({ ...o, [k]: !isOpen }))}>
                    <td className="px-4 h-11"><Mark ok={s.ok} blocking={s.blocking} /></td>
                    <td className="px-4">{s.suite} <span className="text-[13px] text-[#525252]">· {s.lines.filter((l: any) => l.ok).length} of {s.lines.length}{s.reused ? ' · unchanged, kept' : ''}</span></td>
                    <td className="px-4">{s.team}</td>
                    <td className="px-4">{s.blocking ? 'Yes' : 'No'}</td>
                    <td className="px-4 text-right" onClick={e => e.stopPropagation()}>
                      {s.suite === 'Impact' && mine.includes(s.team) && !s.lines[1]?.ok && <Btn kind="ghost" disabled={busy} onClick={() => record.mutate({ kind: 'signoff', artifact: a.id })}>Sign off impact</Btn>}
                      {s.suite === 'Performance' && mine.includes('Ops / Release') && <Btn kind="ghost" disabled={busy} onClick={() => setForm('loadtest')}>Record load test</Btn>}
                      {s.suite === 'Rollback drill' && mine.includes('Ops / Release') && <Btn kind="ghost" disabled={busy} onClick={() => setForm('drill')}>Record drill</Btn>}
                      {s.suite === 'Evidence report' && <a className="text-[#0f62fe] hover:underline" href="#" onClick={async e => { e.preventDefault(); const d = await api.get<any>(`/platform/gate/evidence?project_id=${projectId}&product=${encodeURIComponent(product)}`); const u = URL.createObjectURL(new Blob([JSON.stringify(d, null, 2)], { type: 'application/json' })); const x = document.createElement('a'); x.href = u; x.download = `evidence-${product}.json`; x.click(); URL.revokeObjectURL(u); }}>Download evidence</a>}
                    </td>
                  </tr>,
                  isOpen && <tr key={k + ':lines'}><td></td><td colSpan={4} className="px-4 pb-3">
                    {s.lines.map((l: any, i: number) => (
                      <div key={i} className="flex gap-2 py-1 text-[13px]"><Mark ok={l.ok} blocking={s.blocking} /><div><div>{l.name}</div>{l.detail && <Detail text={String(l.detail)} />}</div></div>
                    ))}
                  </td></tr>,
                ];
              })}
            </tbody>
          </table>
        </div>
      ))}

      {form && (
        <div className="bg-white mb-4 p-4 max-w-[720px]">
          <div className="text-[16px] mb-3">{form === 'loadtest' ? 'Record load test result' : 'Record rollback drill'}</div>
          {form === 'loadtest' && <div className="grid grid-cols-2 gap-3 mb-3">
            <Input id="lt-rate" label="Rate per second" value={lt.rate} onChange={(v: string) => setLt({ ...lt, rate: v })} />
            <Input id="lt-dur" label="Duration" value={lt.duration} onChange={(v: string) => setLt({ ...lt, duration: v })} />
            <Input id="lt-p95" label="p95 (ms)" value={lt.p95} onChange={(v: string) => setLt({ ...lt, p95: v })} />
            <Input id="lt-err" label="Error rate (0 to 1)" value={lt.errorRate} onChange={(v: string) => setLt({ ...lt, errorRate: v })} />
            <Input id="lt-link" label="Report" value={lt.link} onChange={(v: string) => setLt({ ...lt, link: v })} placeholder="tools/loadtest/results/…/report.md" className="col-span-2" />
          </div>}
          <Input id="gl-note" label="Note" value={note} onChange={setNote} />
          <div className="flex gap-2 mt-3">
            <Btn disabled={record.isPending || (form === 'loadtest' && !lt.p95)} onClick={() => record.mutate(form === 'loadtest' ? { kind: 'loadtest', values: { ...lt, p95: Number(lt.p95), errorRate: Number(lt.errorRate) }, note } : { kind: 'drill', note })}>Save</Btn>
            <Btn kind="ghost" onClick={() => setForm(null)}>Cancel</Btn>
          </div>
        </div>
      )}
      {g && !results.length && !run.isPending && <div className="bg-white px-4 py-6 text-[14px] text-[#525252]">Nothing checked yet for {product}</div>}
    </div>
  );
}

// a long check result: the first lines, the rest on demand
function Detail({ text }: { text: string }) {
  const [all, setAll] = useState(false);
  const parts = text.split(/(?<=[.;])\s+(?=[A-Z0-9])/).filter(Boolean);
  const long = parts.length > 3 || text.length > 320;
  return <div className="text-[#525252] break-words whitespace-normal">
    <ul className={`m-0 pl-4 list-disc ${!all && long ? 'line-clamp-3' : ''}`}>{parts.map((x, j) => <li key={j}>{x}</li>)}</ul>
    {long && <button type="button" className="text-[#0f62fe] hover:underline" onClick={() => setAll(a => !a)}>{all ? 'Show less' : 'Show all'}</button>}
  </div>;
}
