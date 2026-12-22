// Releases: what runs in each stage, which release can move next, and what stops a move. The checks are the ones the
// server makes when a release is promoted (platform/ops promote), read early so the reason shows before the press.
/** What a release has to pass before it comes to a stage: nothing, the test cases, or every go-live check as well. */
export type Gate3 = 'none' | 'tests' | 'all';
export interface Stage { name: string; gate?: Gate3; /** a path from before `gate` */ gateTests?: boolean; /** somebody else approves each move to it */ approval?: boolean; promoters?: string; /** dates, e.g. "2026-12-24, 2026-12-31" */ freeze?: string }
export interface Env { id: string; name: string; slug?: string; releaseId?: string | null; updatedAt?: string }
export interface Rel { id: string; name: string; status?: string; createdAt: string; manifest?: any }
export interface Gate { lastRun?: unknown; ready?: boolean; stale?: boolean; blockingFailed?: number; results?: { team: string; ok: boolean; blocking: boolean }[] }
export interface TestResult { ok?: boolean; total?: number; passed?: number; regressions?: number; error?: string }

export const gateOf = (s?: Stage): Gate3 => (s?.gate && ['none', 'tests', 'all'].includes(s.gate) ? s.gate : s?.gateTests === false ? 'none' : 'tests');
/** A path to start from: the environments the project has, else the usual names. A load test or a drill can only be done once a release runs somewhere, so only the last stage asks for everything. */
export const firstPath = (envs: { name: string }[]): Stage[] => (envs.length ? envs.map(e => e.name) : ['QA', 'UAT', 'PROD']).map((name, i, all) => ({ name, gate: i === all.length - 1 ? 'all' : 'tests' }));
/** With gateTests as well, for a server that does not know `gate` yet. */
export const gateToSend = (s: Stage): Stage => { const gate = gateOf(s); return { ...s, gate, gateTests: gate !== 'none' }; };

const up = (s?: string | null) => String(s || '').trim().toUpperCase();
const PROD = ['PROD', 'PRODUCTION'];
export const envOf = (envs: Env[], stage: string) => envs.find(e => up(e.slug || e.name) === up(stage) || up(e.name) === up(stage));
/** Is this the environment the server runs in? A roll back always acts on that one. */
export const runsHere = (e: Env | undefined, server?: string | null) => !!e && !!up(server) && [up(e.slug), up(e.name)].some(n => n === up(server) || (PROD.includes(n) && PROD.includes(up(server))));
/** Today where the person is. The server reads freeze dates in its display time zone, not in UTC, and has the last word. */
export const today = (now = new Date()) => [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(n => String(n).padStart(2, '0')).join('-');
export const frozen = (s: Stage | undefined, day = today()) => !!s?.freeze && new RegExp(`\\b${day}\\b`).test(s.freeze);

export interface StageRow { key: string; name: string; stage?: Stage; env?: Env; release?: Rel; /** the release that can come here next */ next?: Rel; /** the release a roll back goes to */ back?: Rel; here: boolean; state: 'empty' | 'behind' | 'frozen' | 'current' | 'off' }
/** The stages in path order, then the environments that are not on the path. `releases` come newest first. */
export function stageRows(stages: Stage[], envs: Env[], releases: Rel[], server?: string | null, day = today()): StageRow[] {
  const byId = (id?: string | null) => releases.find(r => r.id === id);
  const latest = releases.find(r => r.status !== 'revoked');
  const onPath = new Set<string>();
  const older = (r?: Rel) => { const b = r && releases.find(x => x.status !== 'revoked' && x.id !== r.id && +new Date(x.createdAt) < +new Date(r.createdAt)); return b?.manifest?.full ? b : undefined; };
  const rows = stages.map((stage, i): StageRow => {
    const env = envOf(envs, stage.name); if (env) onPath.add(env.id);
    const release = byId(env?.releaseId); const from = i ? byId(envOf(envs, stages[i - 1].name)?.releaseId) : latest;
    const next = from && from.status !== 'revoked' && from.id !== env?.releaseId ? from : undefined;
    return { key: up(stage.name), name: stage.name, stage, env, release, next, back: older(release), here: runsHere(env, server), state: next && frozen(stage, day) ? 'frozen' : !env?.releaseId ? 'empty' : next ? 'behind' : 'current' };
  });
  return [...rows, ...envs.filter(e => !onPath.has(e.id)).map((env): StageRow => { const release = byId(env.releaseId); return { key: `env:${env.id}`, name: env.name, env, release, back: older(release), here: runsHere(env, server), state: 'off' }; })];
}

export type Move = { kind: 'promote'; to: string; release: Rel } | { kind: 'pin'; env: Env; release?: Rel } | { kind: 'changes'; release: Rel };
/** The move open in the panel: the one in the address, else the first that is possible (a frozen stage last). `move=none` = closed. */
export function openMove(get: (k: string) => string, rows: StageRow[], releases: Rel[]): Move | null {
  const rel = releases.find(r => r.id === get('release'));
  const changes = releases.find(r => r.id === get('changes')); if (changes) return { kind: 'changes', release: changes };
  const env = rows.find(r => r.env?.id && r.env.id === get('env'))?.env; if (env) return { kind: 'pin', env, release: rel };
  const row = get('to') ? rows.find(r => r.stage && (r.key === up(get('to')) || up(r.env?.name) === up(get('to')))) : undefined;
  const asked = rel || row?.next || row?.release || releases.find(r => r.status !== 'revoked');
  if (row && asked) return { kind: 'promote', to: row.key, release: asked };
  if (get('move') === 'none') return null;
  const first = rows.find(r => r.next && r.state !== 'frozen') || rows.find(r => r.next);
  return first ? { kind: 'promote', to: first.key, release: first.next! } : null;
}
/** The address of one move; every other move key is taken out, the tab and the list's own keys stay. */
export const moveAddress = (m: { to?: string; release?: string; env?: string; changes?: string; move?: string } = {}) => ({ to: null, release: null, env: null, changes: null, move: null, ...m });
/** The first stage that does not run this release yet: where "Promote" of an older release starts. */
export const firstWithout = (rows: StageRow[], releaseId: string) => (rows.find(r => r.stage && r.env?.releaseId !== releaseId) || rows.find(r => r.stage))?.key;

/** ok; fail = the server would refuse; wait = being read; later = decided when the release is promoted */
export interface Check { key: string; state: 'ok' | 'fail' | 'wait' | 'later'; text: string; /** which team has how many to fix */ detail?: string; product?: string }
/** products: name → its go-live checks; undefined = being read, null = could not be read. products itself undefined = being read. */
export function promoteChecks(q: { release: Rel; row: StageRow; rows: StageRow[]; products?: Record<string, Gate | null | undefined>; tests?: TestResult; day?: string }): Check[] {
  const { release, row, rows } = q; const out: Check[] = []; const add = (key: string, state: Check['state'], text: string, more: Partial<Check> = {}) => out.push({ key, state, text, ...more });
  if (release.status === 'revoked') add('revoked', 'fail', `${release.name} is revoked: undo the revoke first`);
  if (row.env?.releaseId === release.id) add('same', 'fail', `${release.name} already runs in ${row.name}`);
  const i = rows.indexOf(row); const prev = i > 0 && rows[i - 1].stage ? rows[i - 1] : undefined;
  if (prev) add('previous', prev.env?.releaseId === release.id ? 'ok' : 'fail', prev.env?.releaseId === release.id ? `Live in ${prev.name}` : `${release.name} is not live in ${prev.name} yet: promote it there first`);
  if (row.stage?.freeze) add('freeze', frozen(row.stage, q.day) ? 'fail' : 'ok', frozen(row.stage, q.day) ? `${row.name} is frozen today` : 'Today is not a freeze date');
  const gate = row.stage ? gateOf(row.stage) : 'none';
  if (gate === 'all') {
    if (!q.products) add('products', 'wait', 'Reading the go-live checks');
    for (const [product, g] of Object.entries(q.products || {})) {
      const more = { product };
      if (g === undefined) { add(`gate:${product}`, 'wait', `Reading the checks of ${product}`, more); continue; }
      if (g === null) { add(`gate:${product}`, 'later', `The checks of ${product} could not be read; they are checked when you promote`, more); continue; }
      if (!g.lastRun) { add(`gate:${product}`, 'fail', `${product} is not checked yet`, more); continue; }
      if (!g.ready) { const n = g.blockingFailed ?? 0; add(`gate:${product}`, 'fail', `${product} fails ${n || ''} go-live check${n === 1 ? '' : 's'}`.replace('  ', ' '), { product, detail: teamsToFix(g) }); continue; }
      add(`gate:${product}`, g.stale ? 'fail' : 'ok', g.stale ? `${product} changed since its last check` : `${product} is ready to go live`, more);
    }
  }
  if (gate !== 'none') {
    const t = q.tests;
    if (!t) add('tests', 'later', 'The test cases run when you promote');
    else if (t.error) add('tests', 'fail', `The test cases could not run: ${t.error}`);
    else if (failing(t)) add('tests', 'fail', `${failing(t)} of ${t.total ?? 0} test cases fail`);
    else add('tests', 'ok', `${t.passed ?? 0} of ${t.total ?? 0} test cases pass`);
  }
  if (row.stage?.approval) add('approval', 'later', 'Somebody else approves the move');
  return out;
}
/** Every failing case stops a move, also one that failed before. */
const failing = (t: TestResult) => (t.total !== undefined && t.passed !== undefined ? t.total - t.passed : t.ok === false ? t.regressions ?? 1 : 0);
/** The open request to move this release to this stage. */
export const askedMove = <T extends { targetType: string; targetId: string; status: string; snapshot?: any }>(reviews: T[], releaseId: string, stage: string): T | undefined =>
  reviews.find(r => r.targetType === 'release_promote' && r.targetId === releaseId && r.status === 'PENDING' && up(r.snapshot?.stage) === up(stage));
/** "Risk 2, Validation 1": the blocking checks that fail, by the team that owns them. */
export function teamsToFix(g: Gate): string {
  const by = new Map<string, number>();
  for (const r of g.results || []) if (r.blocking && !r.ok) by.set(r.team, (by.get(r.team) || 0) + 1);
  return Array.from(by, ([t, n]) => `${t} ${n}`).join(', ');
}
/** Why Promote is off, in one line; empty when it is on. */
export function whyOff(checks: Check[]): string {
  const bad = checks.filter(c => c.state === 'fail');
  if (bad.length) return `${bad[0].text}${bad[0].detail ? ` (${bad[0].detail})` : ''}${bad.length > 1 ? `, and ${bad.length - 1} more` : ''}`;
  return checks.some(c => c.state === 'wait') ? 'Reading the checks' : '';
}

export interface Change { kind: string; key: string; name?: string; change: 'added' | 'removed' | 'changed'; fields?: string[] }
/** The difference between two releases by kind, in the server's order. */
export function byKind(changes: Change[]): { kind: string; items: Change[] }[] {
  const m = new Map<string, Change[]>();
  for (const c of changes) m.set(c.kind, [...(m.get(c.kind) || []), c]);
  return Array.from(m, ([kind, items]) => ({ kind, items }));
}
