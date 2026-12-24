'use client';
// Releases: a release is a frozen copy of everything approved in the project. First the stages of the promotion path: what
// runs in each, since when, and what can move there, with its button. Then what is ready to release and the history. A move
// opens beside them: what blocks it, its button, what it changes there. The move and the tab live in the address
// (?to=UAT&release=…, ?changes=…, ?env=…, ?tab=history).
import { useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, downloadFile, releasesApi, environmentsApi, projectsApi, tenantApi } from '@/lib/api';
import { afterGoLive } from '@/lib/after-live';
import { useAuth } from '@/lib/store';
import { appLocale } from '@/lib/locale';
import { useAddress } from '@/lib/address';
import { askedMove, envOf, firstWithout, gateOf, moveAddress, openMove, promoteChecks, stageRows, whyOff, type Env, type Gate, type Rel, type Stage, type StageRow, type TestResult } from '@/lib/release-moves';
import { GroupedList, useListParams, distinctFrom } from '@/components/ui/GroupedList';
import { Empty, OverflowMenu, Status, PassCount, TabRow, WorkArea, type Tone } from '@/components/ui/frame';
import { PageHead, Table, Td, Btn, Input, Modal, Notice, fmtTime } from '@/components/pipeline/ui';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { seesAny, usePerms, useCan, useEnvironment } from '@/lib/perms';
import { isReleased, namesOf, productsNamed } from '@/lib/pick';
import { KeptLive } from '@/components/pipeline/KeptLive';
import { noMoveHere, waitingOn } from '@/lib/release-who';
import { PathEditor } from './PathEditor';
import { MoveChecks, ReleaseChanges, contents } from './MovePanel';
import { Moves } from './Moves';

const relCols = [{ header: 'Release', serverKey: 'name' }, { header: 'Made', serverKey: 'createdAt', type: 'date' }];
const STATE: Record<StageRow['state'], [Tone, string]> = { empty: ['draft', 'Nothing yet'], behind: ['attn', 'Behind'], frozen: ['attn', 'Frozen today'], current: ['pass', 'Up to date'], off: ['draft', 'Off the path'] };
// the year only when it is another one: release and date fit in one row beside the panel
const shortTime = (s?: string | null) => { if (!s) return '—'; const d = new Date(s); return d.toLocaleString(appLocale(), { day: 'numeric', month: 'short', ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }), hour: '2-digit', minute: '2-digit' }); };
const ghost = 'h-8 px-3 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8] whitespace-nowrap';
const cell = '!whitespace-normal break-words py-2 leading-5'; const small = 'text-[12.5px] leading-[18px] text-[#525252]';
type Said = { text: string; tone: 'success' | 'warning' | 'error'; /** when it went live: its decisions since then */ since?: string };

export default function ReleasesPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const qc = useQueryClient(); const router = useRouter(); const at = useAddress();
  const perms = usePerms(); const can = useCan({ projectId });
  const env = useEnvironment();
  const { data: relRows, error: relErr } = useQuery({ queryKey: ['releases', projectId], queryFn: () => releasesApi.list(projectId) });
  const { data: envRows, error: envErr } = useQuery({ queryKey: ['environments', projectId], queryFn: () => environmentsApi.list(projectId) });
  const { data: tenant } = useQuery({ queryKey: ['tenant'], queryFn: tenantApi.current, staleTime: 60_000 });
  const { data: project } = useQuery({ queryKey: ['project', projectId], queryFn: () => projectsApi.get(projectId), staleTime: 60_000 });
  const releases = (relRows || []) as Rel[]; const envs = (envRows || []) as Env[];
  const loaded = !!relRows && !!envRows && !!tenant;
  // the promotion path is configuration (this project's own, else the organization's); nothing is assumed
  const ownPath = ((tenant as any)?.promotionPathByProject?.[project?.id || projectId] || (tenant as any)?.promotionPathByProject?.[projectId]) as Stage[] | undefined;
  const stages: Stage[] = ownPath || (tenant as any)?.promotionPath || [];
  const server = String((tenant as any)?.environment || '');
  const rows = stageRows(stages, envs, releases, server);
  // release, promote and roll back follow the release right (people in no team: organization administrators)
  const mayRelease = can('release', 'release'); const canRelease = !env.production && mayRelease;
  // a stage may name who promotes to it; teams list projects by id, and the address may hold the short name
  const me = useAuth(s => s.user);
  const waits = (s?: Stage) => waitingOn(s?.promoters, me?.email, perms, project?.id || projectId);

  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [envName, setEnvName] = useState('');
  // in the address, so a product's "Add an environment" opens it (?new=environment)
  const adding = mayRelease && at.get('new') === 'environment'; const setAdding = (v: boolean) => at.set({ new: v ? 'environment' : null });
  const [editPath, setEditPath] = useState(false);
  const [rollback, setRollback] = useState<Rel | null>(null);
  const [note, setNote] = useState('');
  const [moveNote, setMoveNote] = useState('');   // why the open move is made; kept with it
  const [kept, setKept] = useState<any[]>([]);
  const [confirming, setConfirming] = useState(false);
  const [msg, setMsg] = useState<Said | null>(null);
  const [undo, setUndo] = useState<{ id: string; name: string; from?: string; at: string } | null>(null);
  const failed = (e: any) => setMsg({ text: String(e?.message || e), tone: 'error' });
  const inv = () => afterGoLive(qc, projectId);

  // ---- the open move
  const move = loaded ? openMove(at.get, rows, releases) : null;
  const go = (m: Parameters<typeof moveAddress>[0]) => { setMsg(null); setMoveNote(''); doPromote.reset(); askMove.reset(); change.reset(); at.set(moveAddress(m)); };
  const promoteTo = (to: string, release?: string) => go({ to, release });
  const row = move?.kind === 'promote' ? rows.find(r => r.key === move.to) : undefined;
  const moveKey = move?.kind === 'promote' ? `${move.release.id}:${move.to}` : '';
  const needGates = !!row?.stage && gateOf(row.stage) === 'all';
  const needTests = !!row?.stage && gateOf(row.stage) !== 'none';
  const { data: topics, isError: noTopics } = useQuery(namesOf('topic', projectId, needGates));
  const products = productsNamed(undefined, topics);
  const gates = useQueries({ queries: (needGates ? products : []).map(p => ({ queryKey: ['gate', projectId, p], queryFn: () => api.get<any>(`/platform/gate?project_id=${projectId}&product=${encodeURIComponent(p)}`).catch(() => null), staleTime: 30_000 })) });
  // the project's cases; each result belongs to the move it was asked for
  const testRun = useMutation({ meta: { silent: true }, mutationFn: async (_key: string): Promise<TestResult> => { try { return await api.post<any>('/platform/ops/test', { projectId, failOn: 'regressions' }); } catch (e: any) { return { ok: false, error: e.message }; } } });
  const checks = move?.kind === 'promote' && row ? promoteChecks({ release: move.release, row, rows, tests: testRun.variables === moveKey ? testRun.data : undefined,
    products: topics ? Object.fromEntries(products.map((p, i) => [p, gates[i]?.data as Gate | null | undefined])) : noTopics ? {} : undefined }) : [];
  const off = whyOff(checks);
  // no button for this person here: the reason stands where the button's own would
  const pinStage = move?.kind === 'pin' ? rows.find(r => r.env?.id === move.env.id)?.stage : undefined;
  const notMine = move?.kind === 'promote' && row ? noMoveHere({ mayRelease, production: env.production, stage: row.name, waitingOn: waits(row.stage) })
    : move?.kind === 'pin' ? noMoveHere({ mayRelease, production: false, stage: move.env.name, waitingOn: waits(pinStage) }) : '';
  const doPromote = useMutation({ meta: { silent: true }, mutationFn: async (m: { releaseId: string; to: string; note?: string }) => { const since = new Date().toISOString(); return { since, r: await api.post<any>('/platform/ops/promote', m) }; },
    onSuccess: ({ since, r }, m) => { setMoveNote(''); if (r.review) { setConfirming(false); setMsg({ text: `${r.release} to ${r.environment} is waiting for approval`, tone: 'success' }); inv(); return; }
      const bad = (r.tests?.total || 0) - (r.tests?.passed || 0); setConfirming(false);
      // the move stays open and shows as done: the button for the next stage never takes the place of the one just pressed
      at.set(moveAddress({ to: m.to, release: m.releaseId }));
      setMsg({ text: `${r.release} is live in ${r.environment}${r.tests?.total ? ` · ${r.tests.passed} of ${r.tests.total} tests pass${bad ? ` · ${bad} failing` : ''}` : ''}`, tone: bad ? 'warning' : 'success', since }); inv(); } });
  // a stage with Approval: the move is asked for and somebody else decides; a release that ran there before goes back without
  const [goesBack, setGoesBack] = useState('');
  const askMove = useMutation({ meta: { silent: true }, mutationFn: (m: { releaseId: string; to: string; note?: string }) => api.post<any>('/platform/reviews', { targetType: 'release_promote', targetId: m.releaseId, to: m.to, note: m.note }),
    onSuccess: r => { setMoveNote(''); setConfirming(false); setMsg({ text: `${r.title} is waiting for approval`, tone: 'success' }); inv(); }, onError: (e: any) => { if (/needs no approval/.test(String(e?.message))) { setConfirming(false); setGoesBack(moveKey); } } });
  const change = useMutation({ meta: { silent: true }, mutationFn: (m: { env: string; release: string }) => environmentsApi.pin(m.env, m.release, moveNote.trim() || undefined),
    onSuccess: () => { setMoveNote(''); setConfirming(false); setMsg({ text: `${move?.kind === 'pin' ? `${move.env.name} runs ${move.release?.name}` : 'The release is changed'}`, tone: 'success' }); inv(); } });

  const create = useMutation({ meta: { silent: true }, mutationFn: () => releasesApi.create({ projectId, name: name.trim() }), onSuccess: () => { setCreating(false); setMsg({ text: `${name.trim()} is made`, tone: 'success' }); setName(''); at.set(moveAddress()); inv(); } });
  const add = useMutation({ meta: { silent: true }, mutationFn: (n: string) => environmentsApi.create({ projectId, name: n.trim() }), onSuccess: () => { setAdding(false); setEnvName(''); inv(); } });
  const askRollback = useMutation({ meta: { silent: true }, mutationFn: () => api.post<any>('/platform/ops/rollback', { releaseId: rollback!.id, note }), onSuccess: (r: any) => { setKept(r?.keptLive || r?.snapshot?.keptLive || []); setMsg({ text: `Rollback to ${rollback!.name} is waiting for approval`, tone: 'success' }); setRollback(null); setNote(''); inv(); } });
  const revoke = useMutation({ meta: { silent: true }, mutationFn: (r: any) => api.post<any>(`/releases/${r.id}/revoke`, {}),
    onSuccess: (out: any, r: any) => { setUndo({ id: r.id, name: r.name, from: out?.revokedFrom, at: new Date().toISOString() }); setMsg(null); inv(); }, onError: failed });
  const restore = useMutation({ meta: { silent: true }, mutationFn: (u: { id: string; from?: string }) => api.post<any>(`/releases/${u.id}/restore`, { to: u.from }), onSuccess: () => { setUndo(null); inv(); }, onError: failed });

  // ---- what is ready to release: rules and flows that differ from the newest release
  // by name: a release carries everything approved, also what the team that releases may not open
  const { data: projRules } = useQuery(namesOf('rule', projectId)); const { data: projFlows } = useQuery(namesOf('flow', projectId));
  const { data: projCases = [] } = useQuery({ queryKey: ['project-cases', projectId], queryFn: () => api.get<any[]>(`/platform/tests?project_id=${projectId}`) });
  const { data: reviews = [] } = useQuery({ queryKey: ['reviews', projectId], queryFn: () => api.get<any[]>(`/platform/reviews?project_id=${projectId}`) });
  const byAsking = !!row?.stage?.approval && goesBack !== moveKey; const asked = move?.kind === 'promote' && row ? askedMove(reviews as any[], move.release.id, row.name) : undefined;
  const latest = releases.find(r => r.status !== 'revoked');
  const inLatest = new Map<string, number>(((latest?.manifest?.rules || []) as any[]).map((x: any) => [x.ruleId, x.version]));
  const flowInLatest = new Map<string, number>(((latest?.manifest?.flows || []) as any[]).map((x: any) => [x.flowId, x.version]));
  const caseBy = (id: string) => (projCases as any[]).filter(c => c.targetId === id || c.ruleId === id);
  const items = [
    ...(projRules || []).map(r => ({ id: r.id, kind: 'Rule', name: r.name, href: r.canView ? `/p/${projectId}/rules/${r.id}` : '', changed: !latest || inLatest.get(r.id) !== r.version, approved: isReleased(r) || r.reviewState === 'APPROVED', waiting: r.reviewState === 'PENDING', cases: caseBy(r.id) })),
    ...(projFlows || []).filter(f => String(f.kind || '').toUpperCase() !== 'INTEGRATION').map(f => ({ id: f.id, kind: 'Flow', name: f.name, href: f.canView ? `/p/${projectId}/flows/${f.id}` : '', changed: !latest || flowInLatest.get(f.id) !== f.version, approved: isReleased(f) || f.reviewState === 'APPROVED', waiting: f.reviewState === 'PENDING', cases: caseBy(f.id) })),
  ];
  const itemsRead = !!relRows && !!projRules && !!projFlows;
  const ready = items.filter(i => i.changed && i.approved), notReady = items.filter(i => i.changed && !i.approved);
  // the newest request of the item, waiting or already approved, says whether Validation signed it off
  const signedOff = (id: string) => !!(reviews as any[]).filter(r => r.targetId === id && ['PENDING', 'APPROVED'].includes(r.status)).sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt))[0]?.signedOffAt;

  // ---- history
  const relParams = useListParams('releases', relCols);
  const tab = at.get('tab').toLowerCase() === 'history' ? 'history' : 'ready';
  const { data: relPage } = useQuery({ queryKey: ['releases-page', projectId, relParams], queryFn: () => api.get<any>(`/releases?project_id=${projectId}&${relParams}`), placeholderData: (p: any) => p, enabled: tab === 'history' });
  const { data: members = [] } = useQuery({ queryKey: ['tenant-members'], queryFn: tenantApi.members });
  const byId = (members as any[]).reduce((m: any, x: any) => (m[x.userId] = x.email, m), {} as Record<string, string>);
  const liveIn = (id: string) => envs.filter(e => e.releaseId === id).map(e => e.name).join(', ');
  const madeBefore = (r: Rel) => releases[releases.findIndex(x => x.id === r.id) + 1];
  const relById = (id?: string | null) => releases.find(r => r.id === id);
  const opts = releases.map(r => ({ value: r.id, label: r.name, hint: r.status === 'revoked' ? 'revoked' : liveIn(r.id) ? `live in ${liveIn(r.id)}` : undefined }));

  const startCreate = () => { create.reset(); setName(new Date().toLocaleDateString('en-CA')); setCreating(true); };
  const startRollback = (r: Rel) => { askRollback.reset(); setNote(''); setRollback(r); };
  const startPin = (e?: Env) => { const x = e || rows.find(r => r.env)?.env; if (x) go({ env: x.id }); };
  const holds = `Holds everything approved now${!itemsRead ? '' : ready.length ? `: ${ready.length} change${ready.length === 1 ? '' : 's'}${latest ? ` since ${latest.name}` : ''}` : latest ? `. Nothing has changed since ${latest.name}` : '. Nothing is approved yet'}`;
  const isProd = (n?: string) => /^prod/i.test(n || '');
  const promote = () => { if (move?.kind !== 'promote') return; (byAsking ? askMove : doPromote).mutate({ releaseId: move.release.id, to: move.to, note: moveNote.trim() || undefined }); };
  const noteField = <Input id="mv-note" label="Note" value={moveNote} onChange={setMoveNote} />;
  const samePin = move?.kind === 'pin' && (!move.release || move.release.id === move.env.releaseId);
  // the button of the open move stands beside its checks; while it is there, New release in the head is not the filled one
  const moveBtn = canRelease && !notMine && move?.kind === 'promote' && row
    ? <Btn disabled={!!off || !!asked || doPromote.isPending || askMove.isPending} title={off || (asked ? 'It waits for approval' : undefined)} aria-describedby={off || asked ? 'move-off' : undefined} onClick={() => { doPromote.reset(); askMove.reset(); if (isProd(row.env?.slug || row.name)) setConfirming(true); else promote(); }}>{byAsking ? (askMove.isPending ? 'Asking' : `Ask to promote to ${row.name}`) : doPromote.isPending ? 'Promoting' : `Promote to ${row.name}`}</Btn>
    : mayRelease && !notMine && move?.kind === 'pin' ? <Btn disabled={samePin} onClick={() => { change.reset(); setConfirming(true); }}>{`Change release of ${move.env.name}`}</Btn> : null;
  // the usual stages not made yet, one press each
  const lanes = stages.map(s => String(s.name)).filter(l => !envOf(envs, l));

  const aside = !move ? null : (
    <div className="space-y-5 text-[14px] text-[#161616]">
      {move.kind === 'promote' && row && <>
        <div className="grid grid-cols-2 gap-3">
          <div className="min-w-0"><label htmlFor="mv-release" className="block text-[12px] text-[#525252] mb-1.5">Release<span className="sr-only">: {move.release.name}</span></label><Dropdown id="mv-release" value={move.release.id} onChange={v => promoteTo(move.to, v)} options={opts} /></div>
          <div className="min-w-0"><label htmlFor="mv-to" className="block text-[12px] text-[#525252] mb-1.5">To<span className="sr-only">: {row.name}</span></label><Dropdown id="mv-to" value={move.to} onChange={v => promoteTo(v, move.release.id)} options={rows.filter(r => r.stage).map(r => ({ value: r.key, label: r.name }))} /></div>
        </div>
        {row.env?.releaseId === move.release.id ? <div id="move-off"><Notice>{move.release.name} runs in {row.name}</Notice></div>
          : asked ? <div id="move-off"><Notice>{move.release.name} waits for approval to go to {row.name}. <Link href={`/p/${projectId}/approvals?review=${asked.id}`} className="text-[#0f62fe] hover:underline">Open the request</Link></Notice></div>
          : notMine ? <Notice>{notMine}</Notice>
          : off && <div id="move-off"><Notice kind={checks.some(c => c.state === 'fail') ? 'error' : 'info'}>{off === 'Reading the checks' ? off : `Cannot be promoted yet: ${off}`}</Notice></div>}
        {moveBtn && !off && !asked && noteField}
        {moveBtn && <div className="flex">{moveBtn}</div>}
        {(doPromote.error || askMove.error) && !confirming && <Notice kind={goesBack === moveKey && !doPromote.error ? 'info' : 'error'}>{String(((doPromote.error || askMove.error) as any).message)}</Notice>}
        <MoveChecks checks={checks.filter(c => c.key !== 'same')} projectId={projectId} promoters={row.stage?.promoters}
          action={canRelease && needTests ? <button type="button" className={ghost} disabled={testRun.isPending} onClick={() => testRun.mutate(moveKey)}>{testRun.isPending ? 'Running the tests' : testRun.data && testRun.variables === moveKey ? 'Run tests again' : 'Run tests now'}</button> : undefined} />
        <ReleaseChanges title={`What changes in ${row.name}`} from={row.release} to={move.release} none={`The first release in ${row.name}`} />
      </>}
      {move.kind === 'pin' && <>
        <div><label htmlFor="pin-env" className="block text-[12px] text-[#525252] mb-1.5">Environment<span className="sr-only">: {move.env.name}</span></label><Dropdown id="pin-env" value={move.env.id} onChange={v => go({ env: v, release: move.release?.id })} options={rows.filter(r => r.env).map(r => ({ value: r.env!.id, label: r.name, hint: r.release?.name }))} /></div>
        <div><label htmlFor="pin-release" className="block text-[12px] text-[#525252] mb-1.5">Release<span className="sr-only">: {move.release?.name || 'none chosen'}</span></label><Dropdown id="pin-release" value={move.release?.id || ''} onChange={v => go({ env: move.env.id, release: v })} options={opts} placeholder="Choose a release" /></div>
        {notMine && <Notice>{notMine}</Notice>}
        <div>{move.env.name} runs {relById(move.env.releaseId)?.name || 'no release'} now{!notMine && samePin && '. Choose the release it should run'}</div>
        {moveBtn && !samePin && noteField}
        {moveBtn && <div className="flex">{moveBtn}</div>}
        {move.release && <ReleaseChanges title={`What changes in ${move.env.name}`} from={relById(move.env.releaseId)} to={move.release} none={`The first release in ${move.env.name}`} />}
      </>}
      {move.kind === 'changes' && <>
        <dl className="m-0 grid grid-cols-[88px_minmax(0,1fr)] gap-y-1"><dt className="text-[#525252]">Made</dt><dd className="m-0 break-words">{fmtTime(move.release.createdAt)}{byId[(move.release as any).createdById] ? ` by ${byId[(move.release as any).createdById]}` : ''}</dd>
          <dt className="text-[#525252]">Live in</dt><dd className="m-0">{liveIn(move.release.id) || 'Nowhere'}</dd><dt className="text-[#525252]">Contents</dt><dd className="m-0">{contents(move.release)}</dd></dl>
        <ReleaseChanges title="What changed" from={madeBefore(move.release)} to={move.release} none="The first release of this project" />
        <Moves releaseId={move.release.id} />
      </>}
    </div>);
  const asideTitle = !move ? undefined : move.kind === 'promote' ? `${move.release.name} to ${row?.name || move.to}` : move.kind === 'pin' ? 'Choose another release' : move.release.name;

  return (
    <div className="page-pad">
      <PageHead title="Releases" primary={canRelease && loaded ? <Btn kind={moveBtn ? 'tertiary' : 'primary'} onClick={startCreate}>New release</Btn> : undefined}
        more={[
          { label: 'New environment', hidden: !mayRelease, onClick: () => { add.reset(); setEnvName(''); setAdding(true); } },
          { label: 'Choose another release', hidden: !mayRelease || !envs.length || !releases.length, onClick: () => startPin(move?.kind === 'promote' ? row?.env : undefined) },
          { label: 'Promotion path', hidden: !perms.admin, onClick: () => setEditPath(true) },
          { label: 'Ready to go live?', href: `/p/${projectId}/go-live` },
        ]} />
      {msg && <div className="mb-4" role="status"><Notice kind={msg.tone}>{msg.text}{msg.since && seesAny(perms, ['products']) && <> · <button type="button" className="text-[#0f62fe] underline" onClick={() => router.push(`/p/${projectId}/monitor/decisions?from=${encodeURIComponent(msg.since!)}&to=${encodeURIComponent(new Date(Math.max(Date.now(), +new Date(msg.since!) + 60_000)).toISOString())}`)}>See live decisions since then</button></>}</Notice></div>}
      {(relErr || envErr) && <div className="mb-4"><Notice kind="error">{String(((relErr || envErr) as any).message)}</Notice></div>}
      {kept.length > 0 && <div className="mb-6"><KeptLive items={kept} /></div>}
      {undo && <div className="mb-3 text-[14px] text-[#161616]">Revoked {undo.name} · {fmtTime(undo.at)} · <button type="button" className="underline" disabled={restore.isPending} onClick={() => restore.mutate(undo)}>Undo</button></div>}

      <WorkArea width={400} asideTitle={asideTitle} asideKey={move ? `${move.kind}:${move.kind === 'promote' ? moveKey : move.kind === 'pin' ? move.env.id : move.release.id}` : undefined} onClose={() => go({})} aside={aside}>
        <h2 className="sr-only">Stages</h2>
        {loaded && !stages.length && (
          <div className="mb-4"><Empty boxed action={perms.admin ? <Btn kind="tertiary" onClick={() => setEditPath(true)}>Set up promotion path</Btn> : undefined}>No promotion path yet{!perms.admin && ': an administrator sets it up'}</Empty></div>)}
        {!loaded ? (relErr || envErr ? null : <div className="space-y-px" aria-busy="true">{[0, 1, 2, 3].map(i => <div key={i} className="h-10 bg-white" />)}</div>) : rows.length > 0 && (
          <Table search={false} head={[{ label: 'Stage', width: '18%' }, 'Live release', { label: 'State', width: '170px' }, 'Can move here', { label: '', width: '110px' }, { label: '', width: '48px' }]}>
            {rows.map(r => { const press = r.stage ? () => promoteTo(r.key) : mayRelease ? () => startPin(r.env) : undefined;
              const on = move?.kind === 'promote' ? move.to === r.key : move?.kind === 'pin' ? move.env.id === r.env?.id : false;
              const request = r.next && askedMove(reviews as any[], r.next.id, r.name); const others = r.next ? waits(r.stage) : '';
              const [tone, word]: [Tone, string] = request ? ['attn', 'Waiting for approval'] : STATE[r.state]; const mine = canRelease && !request && !others && r.state !== 'frozen'; return (
              <tr key={r.key} aria-current={on ? 'true' : undefined} className={press ? 'cursor-pointer hover:bg-[#f4f4f4]' : ''} onClick={e => { if (press && !(e.target as HTMLElement).closest('a, button')) press(); }}>
                <Td className={cell}><span className="font-semibold">{r.name}</span>{r.here && <div className={small}>this server</div>}</Td>
                <Td className={cell}>{r.release ? <>{r.release.name}{r.env?.updatedAt && <div className={small} title={fmtTime(r.env.updatedAt)}>since {shortTime(r.env.updatedAt)}</div>}</> : <span className="text-[#525252]">None</span>}</Td>
                <Td><Status tone={tone}>{word}</Status></Td>
                <Td className={cell}>{r.next ? <>{r.next.name}{(request || others) && <div className={small}>{request ? `asked for by ${request.submittedBy || 'somebody else'}` : `${others} promotes it`}</div>}</> : '—'}</Td>
                <Td className="!px-1">{press && (r.next || !r.stage) && <Btn kind={mine && r.next ? 'tertiary' : 'ghost'} className="!h-8" aria-label={!r.next ? `Change the release of ${r.name}` : mine ? `Promote ${r.next.name} to ${r.name}` : `See the move of ${r.next.name} to ${r.name}`} onClick={press}>{!r.next ? 'Change' : mine ? 'Promote' : 'See move'}</Btn>}</Td>
                <Td className="!px-2"><OverflowMenu small label={`More actions for ${r.name}`} items={[
                    // nothing waits for this stage: another release can still be checked for it
                    { label: mayRelease ? 'Move a release here' : 'See the checks', hidden: !r.stage || !!r.next || !releases.length, onClick: () => promoteTo(r.key) },
                    { label: `What changed in ${r.release?.name}`, hidden: !r.release, onClick: () => go({ changes: r.release!.id }) },
                    { label: 'Choose another release', hidden: !mayRelease || !r.env || !releases.length, onClick: () => startPin(r.env) },
                    { label: `Add ${r.name} environment`, hidden: !canRelease || !!r.env, onClick: () => { environmentsApi.create({ projectId, name: r.name }).then(inv, failed); } },
                    // a roll back always acts on the environment this server runs, so only its row offers it
                    { label: `Roll back to ${r.back?.name}`, hidden: !mayRelease || !r.here || !r.back, onClick: () => startRollback(r.back!) },
                  ]} /></Td>
              </tr>); })}
          </Table>)}

        <div className="mt-6 mb-4"><TabRow tabs={[{ key: 'ready', label: 'Ready to release', count: itemsRead ? ready.length : undefined }, { key: 'history', label: 'History' }]} tab={tab} onTab={k => at.set({ tab: k === 'history' ? k : null })} /></div>
        {tab === 'ready' && (<>
          <h2 className="sr-only">Ready to release</h2>
          {!itemsRead ? <div className="h-40 bg-white" aria-busy="true" /> : (
            <Table head={[{ label: latest ? `Changed since ${latest.name}` : 'Not released yet', width: '46%' }, 'Tests', { label: 'Signed off', width: '130px' }]}
              empty={ready.length ? undefined : <Empty action={!items.length && seesAny(perms, ['products']) && <Link href={`/p/${projectId}/topics`} className="h-9 rounded px-3.5 inline-flex items-center border border-[#c6c6c6] bg-white text-[13px] text-[#0f62fe] hover:bg-[#f4f4f4] hover:no-underline">Open products</Link>}>{!items.length ? 'No rules or flows in this project yet' : notReady.length ? 'Nothing approved is waiting for a release' : `Nothing has changed since ${latest?.name || 'the last release'}`}</Empty>}>
              {ready.map(it => (
                <tr key={it.id}>
                  <Td className={cell}>{it.href ? <Link href={it.href} className="text-[#0f62fe] hover:underline">{it.name}</Link> : it.name} <span className="text-[13px] text-[#6f6f6f]">{it.kind}</span></Td>
                  <Td>{it.cases.length ? <PassCount pass={it.cases.filter((c: any) => c.lastStatus === 'PASS').length} total={it.cases.length} /> : <span className="text-[#6f6f6f]">No cases</span>}</Td>
                  <Td>{signedOff(it.id) ? 'Yes' : '—'}</Td>
                </tr>))}
            </Table>)}
          {itemsRead && notReady.length > 0 && <details className="panel-box mt-4"><summary className="h-10 px-4 flex items-center cursor-pointer text-[14px] text-[#0f62fe]">Changed, not approved, {notReady.length}</summary>
            <ul className="m-0 px-4 pb-3 list-none space-y-1 text-[14px]">{notReady.map(it => <li key={it.id} className="flex gap-3">{it.href ? <Link href={it.href} className="truncate text-[#0f62fe] hover:underline">{it.name}</Link> : <span className="truncate">{it.name}</span>}<span className="text-[#525252] whitespace-nowrap">{it.waiting ? 'waiting for approval' : 'draft, not submitted'}</span></li>)}</ul></details>}
        </>)}
        {tab === 'history' && (<>
          <h2 className="sr-only">History</h2>
          <GroupedList listKey="releases" groupDefault="none" server={{ total: relPage?.total ?? 0, distinct: distinctFrom(`/releases?project_id=${projectId}&${relParams}`) }} isLoading={!relPage}
            rows={((relPage?.items || []) as any[]).map((r: any) => ({ ...r, owner: byId[r.createdById] || null, updatedAt: r.createdAt, status: r.status === 'revoked' ? 'revoked' : liveIn(r.id) ? 'Live' : 'Made' }))}
            activeId={move?.kind === 'changes' ? move.release.id : null} onRowClick={(r: any) => go({ changes: r.id })}
            emptyText="No release yet"
            columns={[
              { header: 'Release', serverKey: 'name', minWidth: 170, value: (r: any) => r.name, cell: (r: any) => <><span className="font-semibold whitespace-normal break-words">{r.name}</span>{r.status === 'revoked' && <span className="ml-2"><Status tone="draft">Revoked</Status></span>}</> },
              { header: 'Live in', minWidth: 110, priority: 1, cell: (r: any) => liveIn(r.id) || '—' },
              { header: 'Made', minWidth: 200, priority: 2, serverKey: 'createdAt', type: 'date', value: (r: any) => r.createdAt, cell: (r: any) => { const s = `${fmtTime(r.createdAt)}${r.owner ? ` · ${r.owner}` : ''}`; return <span title={s}>{s}</span>; } },
              { header: 'Contents', minWidth: 220, priority: 3, cell: (r: any) => <span title={contents(r)}>{contents(r)}</span> },
            ]}
            rowActions={(r: any) => [
              { label: 'Promote…', hidden: !canRelease || r.status === 'revoked' || !stages.some(s => !waits(s)), onClick: () => promoteTo(firstWithout(rows, r.id) || '', r.id) },
              { label: 'What changed', onClick: () => go({ changes: r.id }) },
              { label: 'Export', hidden: !r.manifest?.full, onClick: () => { downloadFile(`/platform/ops/export?release_id=${r.id}&format=zip`, `${r.name}.zip`).catch(failed); } },
              { label: `Roll back ${server || 'this server'} to this`, hidden: !mayRelease || !r.manifest?.full, onClick: () => startRollback(r) },
              { label: 'Revoke', danger: true, hidden: !canRelease || r.status === 'revoked' || !!liveIn(r.id), onClick: () => revoke.mutate(r) },
            ]} />
        </>)}
      </WorkArea>

      {confirming && move?.kind === 'promote' && row && (
        <Modal title={`Promote to ${row.name}`} danger onClose={() => setConfirming(false)} onSubmit={promote} submitLabel={byAsking ? 'Ask for approval' : doPromote.isPending ? 'Promoting' : 'Promote'} submitDisabled={doPromote.isPending || askMove.isPending} error={doPromote.error || askMove.error ? String(((doPromote.error || askMove.error) as any).message) : null}>
          <p>{byAsking ? `When somebody else approves it, ${row.name}` : row.name} runs {move.release.name} instead of {row.release?.name || 'no release'}.</p>
        </Modal>)}
      {confirming && move?.kind === 'pin' && move.release && (
        <Modal title={`Change the release of ${move.env.name}`} danger={isProd(move.env.slug || move.env.name)} onClose={() => setConfirming(false)} onSubmit={() => change.mutate({ env: move.env.id, release: move.release!.id })} submitLabel="Change release" submitDisabled={change.isPending} error={change.error ? String((change.error as any).message) : null}>
          <p>{move.env.name} runs {move.release.name} instead of {relById(move.env.releaseId)?.name || 'no release'}.</p>
        </Modal>)}
      {editPath && <PathEditor projectId={project?.id || projectId} own={!!ownPath} stages={stages} envs={envs} onClose={() => setEditPath(false)} />}
      {adding && (
        <Modal title="New environment" onClose={() => setAdding(false)} onSubmit={() => add.mutate(envName)} submitLabel={add.isPending ? 'Adding…' : 'Add'} submitDisabled={!envName.trim() || add.isPending} error={add.error ? String((add.error as any).message) : null}>
          <Input id="env-name" label="Name" value={envName} onChange={setEnvName} placeholder="UAT" />
          {lanes.length > 0 && <div className="mt-3 flex flex-wrap gap-2">{lanes.map(l => <button key={l} type="button" className="h-8 px-3 border border-[#8d8d8d] text-[14px] hover:bg-[#e8e8e8]" onClick={() => setEnvName(l)}>{l}</button>)}</div>}
        </Modal>)}
      {creating && (
        <Modal title="New release" onClose={() => setCreating(false)} onSubmit={() => create.mutate()} submitLabel={create.isPending ? 'Making' : 'Make release'} submitDisabled={!name.trim() || create.isPending} error={create.error ? String((create.error as any).message) : null}>
          <Input id="rel-name" label="Name" value={name} onChange={setName} />
          <p>{holds}</p>
        </Modal>)}
      {rollback && (
        <Modal title={`Roll back to ${rollback.name}`} onClose={() => setRollback(null)} onSubmit={() => askRollback.mutate()} submitLabel={askRollback.isPending ? 'Sending' : 'Send for approval'} submitDisabled={askRollback.isPending} danger error={askRollback.error ? String((askRollback.error as any).message) : null}>
          <div className="text-[14px] mb-3">Once approved, everything in {server || 'the environment of this server'} goes back to {rollback.name} and a new release equal to it is made.</div>
          <Input id="rb-note" label="Why" value={note} onChange={setNote} />
        </Modal>)}
    </div>
  );
}
