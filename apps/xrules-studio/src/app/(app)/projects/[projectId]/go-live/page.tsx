'use client';
// Ready to go live? One list of what stops one product release: what is wrong, where, who fixes it, and the button to do it;
// what blocks comes first, a person's own team before others. What passes and what is in the release are folded. The chosen
// check, or the form that records its result, opens beside the row (?product=, ?check=, ?team=), and so do the thresholds,
// for the people of the teams that own them (?show=thresholds).
import { useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronRight } from 'lucide-react';
import { api } from '@/lib/api';
import { useAddress } from '@/lib/address';
import { oneItem, teamsIn, toFix, verdictOf, wrongIn, type GateCheck, type GateLimit, type GateLine } from '@/lib/gate-view';
import { Empty, Status, WorkArea } from '@/components/ui/frame';
import { Btn, Input, Notice, PageHead, Table, Td, fmtTime } from '@/components/pipeline/ui';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { namesOf, productsNamed } from '@/lib/pick';
import { seesAny, usePerms } from '@/lib/perms';
import { closedPage } from '@/lib/page-view';
import { Thresholds } from '@/components/gate/Thresholds';

const KIND: Record<string, string> = { topic: 'Product rules', scorecard: 'Scorecard', api: 'Decision API' };
const cell = '!whitespace-normal break-words py-2 leading-5';

const fold = 'h-10 flex items-center gap-2 cursor-pointer text-[14px] text-[#0f62fe]';

function Mark({ ok, blocking }: { ok: boolean; blocking?: boolean }) {
  return <span role="img" className={`inline-block w-5 shrink-0 font-semibold ${ok ? 'text-[#198038]' : blocking === false ? 'text-[#8a3800]' : 'text-[#da1e28]'}`} aria-label={ok ? 'passed' : 'failed'}>{ok ? '✓' : '✗'}</span>;
}

export default function GoLivePage() {
  const { projectId } = useParams<{ projectId: string }>();
  const at = useAddress();
  const qc = useQueryClient();
  const { data: topics, isFetched: topicsRead, error: topicsErr } = useQuery({ queryKey: ['topics', projectId], queryFn: () => api.get<any[]>(`/platform/topics?project_id=${projectId}`) });
  // who releases follows every product, also those of teams whose rules they may not view
  const perms = usePerms(); const releases = seesAny(perms, ['release']);
  const { data: names, isFetched: namesRead } = useQuery(namesOf('topic', projectId, releases));
  const products = productsNamed(topics, names);
  const product = at.get('product') || products[0] || '';
  const qk = ['gate', projectId, product];
  const read = (p: string) => api.get<any>(`/platform/gate?project_id=${projectId}&product=${encodeURIComponent(p)}`);
  const { data: g, error: loadErr } = useQuery({ queryKey: qk, queryFn: () => read(product), enabled: !!product, refetchInterval: (q: any) => (q.state.data?.running ? 3000 : false) });
  // the other products' state, shown in the product list
  const others = useQueries({ queries: products.filter(p => p !== product).map(p => ({ queryKey: ['gate', projectId, p], queryFn: () => read(p).catch(() => null), staleTime: 30_000 })) });
  const stateOf = (p: string) => verdictOf(p === product ? g : others[products.filter(x => x !== product).indexOf(p)]?.data)?.text;
  const [form, setForm] = useState<null | { key: string; kind: 'loadtest' | 'drill' }>(null);
  const [lt, setLt] = useState({ rate: '40', duration: '3m', p95: '', errorRate: '0', link: '' });
  const [note, setNote] = useState('');
  const set = (p: string, d: any) => qc.setQueryData(['gate', projectId, p], d);
  const run = useMutation({ mutationFn: (m: { product: string; all: boolean }) => api.post<any>('/platform/gate/run', { projectId, ...m }), onSuccess: (d: any, m) => set(m.product, d) });
  const record = useMutation({ mutationFn: (b: any) => api.post<any>('/platform/gate/record', { projectId, ...b }), onSuccess: (d: any, b: any) => { set(b.product, d); setForm(null); setNote(''); } });
  const evidence = useMutation({ mutationFn: async () => { const d = await api.get<any>(`/platform/gate/evidence?project_id=${projectId}&product=${encodeURIComponent(product)}`);
    const u = URL.createObjectURL(new Blob([JSON.stringify(d, null, 2)], { type: 'application/json' })); const x = document.createElement('a'); x.href = u; x.download = `evidence-${product}.json`; x.click(); URL.revokeObjectURL(u); } });

  const results: GateCheck[] = g?.results || []; const artifacts: any[] = g?.artifacts || [];
  const artifact = (id: string) => artifacts.find(a => a.id === id);
  const where = (c: GateCheck): string => artifact(c.artifact)?.name || c.artifactName || '—';
  // team order is the organization's own (Settings › Teams), not a fixed list
  const { data: accessCfg } = useQuery({ queryKey: ['access'], queryFn: () => api.get<any>('/tenant/access'), retry: false });
  const order: string[] = Array.from(new Set((((accessCfg as any)?.teams || []) as any[]).map((t: any) => t.name)));
  const teams = teamsIn(results, order); const team = teams.includes(at.get('team')) ? at.get('team') : '';
  const mine: string[] = g?.myTeams || [];
  const shown = results.filter(r => !team || r.team === team);
  // what blocks before what does not, and in each a person's own team first
  const failed = toFix(shown, mine, order).flatMap(x => x.checks).sort((a, b) => Number(b.blocking) - Number(a.blocking)); const passed = shown.filter(r => r.ok); const stops = failed.filter(r => r.blocking).length;
  const sel = results.find(r => r.key === at.get('check')) || null;
  const limits: GateLimit[] = g?.limits || []; const mayLimit = limits.some(l => l.mine); const limiting = !sel && mayLimit && at.get('show') === 'thresholds';
  const recording = sel && form?.key === sel.key ? form.kind : null;
  const one = oneItem(results);
  const busy = run.isPending || record.isPending || !!g?.running;
  const err = (topicsErr || loadErr || run.error || record.error || evidence.error || (g?.runError ? { message: g.runError } : null)) as any;
  const verdict = verdictOf(run.isPending ? { running: true } : g);
  const changed = artifacts.filter(a => a.changed);
  const pick = (c: GateCheck, kind?: 'loadtest' | 'drill') => { record.reset(); setForm(kind ? { key: c.key, kind } : null); at.set({ check: c.key, show: null }); };
  const startRun = (all: boolean) => run.mutate({ product, all });
  const runLabel = busy && g?.running ? 'Checking…' : g?.lastRun ? 'Check what changed' : 'Run all checks';

  /** What the owner of a check does about it; the same rights as the server asks for. */
  const action = (c: GateCheck, inPanel = false) => {
    const btn = (label: string, disabled: boolean, onClick: () => void) => <Btn type="button" kind="tertiary" className={inPanel ? '' : '!h-8'} disabled={disabled} onClick={onClick}>{label}</Btn>;
    if (c.suite === 'Impact' && mine.includes(c.team) && !c.lines[1]?.ok) return btn('Sign off impact', busy, () => record.mutate({ product, kind: 'signoff', artifact: c.artifact }));
    if (c.suite === 'Performance' && mine.includes(c.team)) return btn('Record load test', busy, () => pick(c, 'loadtest'));
    if (c.suite === 'Rollback drill' && mine.includes(c.team)) return btn('Record drill', busy, () => pick(c, 'drill'));
    if (c.suite === 'Evidence report') return btn('Download evidence', evidence.isPending, () => evidence.mutate());
    return null;
  };
  /** The rule, scorecard or API a check is about, a link when this person may open it. */
  const placeOf = (id: string, type: string, name: string) => {
    const href = type === 'topic' ? ((topics || []).some(t => t.id === id) ? `topics/${id}` : '') : type === 'scorecard' ? (closedPage('scorecards', perms) ? '' : `scorecards?id=${id}`) : type === 'api' ? 'apis' : '';
    return href ? <Link href={`/p/${projectId}/${href}`} className="text-[#0f62fe] hover:underline">{name}</Link> : name;
  };
  const row = (c: GateCheck) => (
    <tr key={c.key} aria-current={sel?.key === c.key ? 'true' : undefined} className="cursor-pointer hover:bg-[#f4f4f4]" onClick={e => { if (!(e.target as HTMLElement).closest('a, button')) pick(c); }}>
      <Td className={cell}><span className="flex"><Mark ok={c.ok} blocking={c.blocking} /><span className="min-w-0"><button type="button" onClick={() => pick(c)} className="text-left text-[#0f62fe] hover:underline">{c.suite}</button>
        <span className="block text-[13px] text-[#525252]">{c.ok ? `${c.lines.length} of ${c.lines.length} pass${c.reused ? ', unchanged' : ''}` : `${c.blocking ? '' : 'Does not block: '}${wrongIn(c)}`}</span></span></span></Td>
      {!one && <Td className={cell}>{placeOf(c.artifact, c.artifactType, where(c))}<div className="text-[13px] text-[#525252]">{KIND[c.artifactType] || c.artifactType}</div></Td>}
      <Td className={cell}>{c.team}{mine.includes(c.team) && <div className="text-[13px] text-[#525252]">your team</div>}</Td>
      <Td className="!px-2">{action(c)}</Td>
    </tr>);
  const head = (what: string, who: string) => [what, ...(one ? [] : [{ label: 'Where', width: '24%' }]), { label: who, width: '18%' }, { label: '', width: '170px' }];
  const checkedLine = g?.lastRun && [`Checked ${fmtTime(g.lastRun.at)} by ${g.lastRun.by}`, `${g.passed} of ${g.checks} lines pass`, g.lastRun.rerun?.length ? `checked again: ${g.lastRun.rerun.join(', ')}` : !g.stale && 'nothing had changed', g.submitted && `submitted ${fmtTime(g.submitted)}`].filter(Boolean).join(' · ');

  const aside = !g ? null : sel ? (
    <div className="space-y-4 text-[14px] text-[#161616]">
      {recording ? (
        <form className="space-y-3" onSubmit={e => { e.preventDefault(); record.mutate(recording === 'loadtest' ? { product, kind: 'loadtest', values: { ...lt, p95: Number(lt.p95), errorRate: Number(lt.errorRate) }, note } : { product, kind: 'drill', note }); }}>
          <h3 className="m-0 text-[14px] font-semibold">{recording === 'loadtest' ? 'Record load test result' : 'Record rollback drill'}</h3>
          {recording === 'loadtest' && <div className="grid grid-cols-2 gap-3">
            <Input id="lt-p95" label="p95 (ms)" value={lt.p95} onChange={(v: string) => setLt({ ...lt, p95: v })} />
            <Input id="lt-err" label="Error rate (0 to 1)" value={lt.errorRate} onChange={(v: string) => setLt({ ...lt, errorRate: v })} />
            <Input id="lt-rate" label="Rate per second" value={lt.rate} onChange={(v: string) => setLt({ ...lt, rate: v })} />
            <Input id="lt-dur" label="Duration" value={lt.duration} onChange={(v: string) => setLt({ ...lt, duration: v })} />
            <Input id="lt-link" label="Report" value={lt.link} onChange={(v: string) => setLt({ ...lt, link: v })} placeholder="tools/loadtest/results/…/report.md" className="col-span-2" />
          </div>}
          <Input id="gl-note" label="Note" value={note} onChange={setNote} />
          {record.error && <Notice kind="error">{String((record.error as any).message)}</Notice>}
          <div className="flex gap-2"><Btn type="submit" kind="tertiary" disabled={record.isPending || (recording === 'loadtest' && !lt.p95)}>{record.isPending ? 'Saving' : 'Save'}</Btn><Btn type="button" kind="ghost" onClick={() => setForm(null)}>Cancel</Btn></div>
        </form>
      ) : action(sel, true)}
      <dl className="m-0 grid grid-cols-[88px_minmax(0,1fr)] gap-y-1">
        <dt className="text-[#525252]">Where</dt><dd className="m-0 break-words">{KIND[sel.artifactType] || sel.artifactType} {placeOf(sel.artifact, sel.artifactType, where(sel))}{artifact(sel.artifact)?.pin != null ? `, pinned v${artifact(sel.artifact).pin}` : ''}</dd>
        <dt className="text-[#525252]">{sel.ok ? 'Team' : 'Who fixes it'}</dt><dd className="m-0">{sel.team}</dd>
        <dt className="text-[#525252]">Release</dt><dd className="m-0">{sel.blocking ? 'Blocked while this fails' : 'Not blocked by this'}</dd>
      </dl>
      <div>{[...sel.lines.filter(l => !l.ok), ...sel.lines.filter(l => l.ok)].map((l: GateLine, i) => <div key={i} className="flex py-2 border-t border-[#e0e0e0]"><Mark ok={l.ok} blocking={sel.blocking} /><div className="min-w-0 flex-1 break-words"><div>{l.name}</div>{l.detail && <Detail text={String(l.detail)} />}</div></div>)}</div>
    </div>
  ) : limiting ? (
    <Thresholds key={product} limits={limits} busy={record.isPending} error={record.error ? String((record.error as any).message) : undefined} onSave={(values, done) => record.mutate({ product, kind: 'config', values }, { onSuccess: done })} />
  ) : null;
  const inRelease = artifacts.length > 0 && (
    <details className="group mt-4"><summary className={fold}><ChevronRight aria-hidden className="h-4 w-4 group-open:rotate-90" />In this release, {artifacts.length}</summary>
      <Table search={false} head={['Name', { label: 'Type', width: '24%' }, { label: 'Changed since checked', width: '24%' }]}>
        {artifacts.map(a => <tr key={a.id}><Td className={cell}>{placeOf(a.id, a.type, a.name)}{a.pin != null && <div className="text-[13px] text-[#525252]">pinned v{a.pin}</div>}</Td><Td>{KIND[a.type] || a.type}</Td><Td>{g?.lastRun ? (a.changed ? 'Yes' : 'No') : '—'}</Td></tr>)}
      </Table></details>);

  return (
    <div className="page-pad">
      <PageHead title="Ready to go live?" status={verdict ? <Status tone={verdict.tone}>{verdict.text}</Status> : undefined}
        actions={<>
          {g?.ready && !g.stale && <Link href={`/p/${projectId}/releases`} className="h-9 rounded px-3.5 inline-flex items-center border border-[#c6c6c6] bg-white text-[13px] text-[#0f62fe] hover:bg-[#f4f4f4] hover:no-underline">Promote in Releases</Link>}
          {products.length > 0 && <div className="w-[240px]" role="group" aria-label="Product release"><Dropdown id="gl-product" value={product} onChange={p => { setForm(null); run.reset(); record.reset(); at.set({ product: p, check: null, team: null, show: null }); }} options={products.map(p => ({ value: p, label: p, hint: stateOf(p) }))} /></div>}
        </>}
        more={[{ label: 'Run everything again', hidden: !g?.lastRun, disabled: busy, onClick: () => startRun(true) }, { label: 'Download evidence', hidden: !product, disabled: evidence.isPending, onClick: () => evidence.mutate() }, { label: 'Thresholds', hidden: !mayLimit, onClick: () => { setForm(null); record.reset(); at.set({ show: 'thresholds', check: null }); } }, { label: 'Releases', href: `/p/${projectId}/releases` }]}
        primary={product ? <Btn disabled={busy} onClick={() => startRun(false)}>{runLabel}</Btn> : undefined} />
      {err && !((recording || limiting) && record.error) && <div className="mb-4"><Notice kind="error">{String(err.message || err)}</Notice></div>}
      {topicsRead && (namesRead || !releases) && !topicsErr && !product ? (
        <Empty boxed action={seesAny(perms, ['products']) && <Link href={`/p/${projectId}/topics`} className="h-9 rounded px-3.5 inline-flex items-center border border-[#c6c6c6] bg-white text-[13px] text-[#0f62fe] hover:bg-[#f4f4f4] hover:no-underline">Open products</Link>}>{seesAny(perms, ['products', 'release']) ? 'No product with a product release in this project yet' : 'Your team cannot view the products of this project'}</Empty>
      ) : !g ? (loadErr || topicsErr ? null : <div className="space-y-px" aria-busy="true">{[0, 1, 2, 3, 4].map(i => <div key={i} className="h-10 bg-white" />)}</div>) : (
        <WorkArea width={limiting ? 400 : 360} asideTitle={sel ? sel.suite : limiting ? 'Thresholds' : undefined} asideKey={sel?.key || (limiting ? 'thresholds' : undefined)} onClose={() => { setForm(null); at.set({ check: null, show: null }); }} aside={aside}>
          {!results.length ? (
            <><Empty boxed>{busy ? `Checking ${product}` : `Nothing is checked yet for ${product}`}</Empty>{inRelease}</>
          ) : (<>
            <div className="mb-4 flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
              <div className="min-w-0"><h2 className="m-0 text-[16px] text-[#161616]">{stops ? `${stops} of ${shown.length} checks stop the release` : team || failed.length ? `Nothing${team ? ` of ${team}` : ''} stops the release` : `All ${shown.length} checks pass`}</h2>
                {checkedLine && <div className="mt-1 text-[13px] text-[#525252] break-words">{checkedLine}</div>}
                {changed.length > 0 && <div className="mt-1 text-[13px] text-[#525252] break-words">Changed since then: {changed.map(a => a.name).join(', ')}</div>}</div>
              {teams.length > 1 && <div className="w-[220px]" role="group" aria-label="Team"><Dropdown id="gl-team" value={team} onChange={v => at.set({ team: v })} options={[{ value: '', label: 'All teams' }, ...teams.map(t => { const n = results.filter(r => r.team === t && r.blocking && !r.ok).length; return { value: t, label: t, hint: n ? `${n} to fix` : undefined }; })]} /></div>}
            </div>
            {failed.length > 0 && <Table search={false} head={head('What is wrong', 'Who fixes it')}>{failed.map(row)}</Table>}
            {passed.length > 0 && <details className="group mt-4" open={!failed.length || undefined}>
              <summary className={fold}><ChevronRight aria-hidden className="h-4 w-4 group-open:rotate-90" />Passed, {passed.length}</summary>
              <Table search={false} head={head('Check', 'Team')}>{passed.map(row)}</Table>
            </details>}
            {inRelease}
          </>)}
        </WorkArea>)}
    </div>
  );
}

// a long check result: the first lines, the rest on demand
function Detail({ text }: { text: string }) {
  const [all, setAll] = useState(false);
  const parts = text.split(/(?<=[.;])\s+(?=[A-Z0-9])/).filter(Boolean);
  const long = parts.length > 3 || text.length > 320;
  return <div className="text-[13px] text-[#525252] break-words whitespace-normal">
    <ul className={`m-0 pl-4 list-disc ${!all && long ? 'line-clamp-3' : ''}`}>{parts.map((x, j) => <li key={j}>{x}</li>)}</ul>
    {long && <button type="button" className="text-[#0f62fe] hover:underline" onClick={() => setAll(a => !a)}>{all ? 'Show less' : 'Show all'}</button>}
  </div>;
}
