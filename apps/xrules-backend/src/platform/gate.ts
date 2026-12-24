// "Ready to go live?" — every check of every artifact in a product release, each owned by a team.
// A release of a product holds its topics (rules), the scorecards they pin and the decision API that serves them.
// Each artifact carries suites from the teams: Risk (reference match, monotonic bins, gaps/overlaps, distribution),
// Model Validation (KS, Gini/AUC, PSI vs baseline, backtest; approval), Credit Policy (expected results, line coverage,
// regression), Policy Approver (impact, sign-off), Architecture (API contract, mocks, resilience, security),
// Ops / Release (performance, smoke, rollback drill) and Audit (evidence report).
// Runs are kept in the audit log (gate.run), with a hash per artifact: a run re-checks only artifacts that changed.
// Submit is refused while a blocking check fails, naming the team that must fix it.
import { failedSteps } from './served.js';
import { createHash } from 'crypto';
import { prisma } from '../config/database.js';
import { NotFoundError, ValidationError, AppError, ForbiddenError } from '../utils/errors.js';
import { assertEdit, assertProjectAccess } from '../services/_access.js';
import { GO_LIVE_AREAS, maySeeAny } from '../services/view.js';
import type { AuthUser } from '../middleware/auth.js';
import { TEAMS, hasTeam, teamsFor } from './teams.js';
import { contractOf, evaluate } from './scorecards.js';
import { isOver } from '../services/effective.js';
import { dayIn, zoneOf } from './decision-day.js';
import { ksAuc } from './ranking.js';

export type Line = { ok: boolean; name: string; detail?: string; value?: any };
export type SuiteResult = { key: string; artifact: string; artifactType: 'topic' | 'scorecard' | 'api'; artifactName: string; team: string; suite: string; blocking: boolean; lines: Line[]; ok: boolean; ms: number; reused?: boolean; at: string };
type Artifact = { id: string; type: 'topic' | 'scorecard' | 'api'; name: string; hash: string; topicId?: string; /** run beside the system it replaces */ beside?: boolean; item?: any; refRule?: any; pin?: any; op?: any };

const sha = (x: any) => createHash('sha1').update(JSON.stringify(x)).digest('hex').slice(0, 16);
const key = (projectId: string, product: string) => `${projectId}:${product}`;
const isReject = (v: any) => /reject/i.test(String(v ?? ''));
/** A word in a request, flat ("A.B": 1) or nested ({ A: { B: 1 } }). */
const getW = (o: any, w: string) => (o && w in o ? o[w] : w.split('.').reduce((a: any, k) => a?.[k], o));
function setW(o: any, w: string, v: any) { const c = JSON.parse(JSON.stringify(o || {})); if (w in c || !w.includes('.')) { c[w] = v; return c; } const ks = w.split('.'); let x = c; for (const k of ks.slice(0, -1)) x = x[k] = x[k] && typeof x[k] === 'object' ? x[k] : {}; x[ks[ks.length - 1]] = v; return c; }
const pct = (x: number) => `${(x * 100).toFixed(1)}%`;

// ---------- the release: product → artifacts
async function artifactsOf(projectId: string, product: string): Promise<{ topics: any[]; list: Artifact[] }> {
  const topics = await prisma.topic.findMany({ where: { projectId, deletedAt: null, OR: [{ product }, { id: product }] }, orderBy: { name: 'asc' } });
  if (!topics.length) throw new NotFoundError(`Product ${product}`);
  const list: Artifact[] = [];
  for (const t of topics) {
    const rules = await prisma.rule.findMany({ where: { topicId: t.id, status: { not: 'ARCHIVED' as any } }, orderBy: { id: 'asc' } });
    const cases = await prisma.testCase.findMany({ where: { deletedAt: null, targetType: 'topic', targetId: t.id }, select: { id: true, input: true, expectations: true }, orderBy: { id: 'asc' } });
    const old = await prisma.shadowRun.findUnique({ where: { topicId: t.id }, select: { endedAt: true } });
    const beside = !!old && (!old.endedAt || !!(await prisma.shadowAnswer.findFirst({ where: { topicId: t.id }, select: { id: true } })));   // after the end as long as requests are kept
    list.push({ id: t.id, type: 'topic', name: t.name, topicId: t.id, ...(beside && { beside }), hash: sha([t.stages, t.settings, rules.map(r => [r.id, r.definition, r.libraryRef]), cases.map(c => [c.id, c.input, c.expectations])]) });
    for (const r of rules) {
      const ref: any = r.libraryRef; if (!ref?.itemId) continue;
      const item = await prisma.rule.findUnique({ where: { id: ref.itemId } });
      if (!item || !contractOf(item)) continue;
      const vs = await prisma.ruleVersion.findMany({ where: { ruleId: item.id }, select: { version: true, status: true, definition: true }, orderBy: { version: 'asc' } });
      list.push({ id: item.id, type: 'scorecard', name: `Scorecard ${contractOf(item)!.code} · ${item.name}`, topicId: t.id, item, refRule: r, pin: ref.pin,
        hash: sha([item.definition, item.outputSchema, vs, ref.pin, cases.map(c => [c.id, c.input, c.expectations])]) });
    }
    const ops = await prisma.apiOperation.findMany({ where: { spec: { projectId } }, include: { flow: true, spec: { include: { project: { include: { workspace: true } } } } } });
    for (const o of ops.filter(o => ((o.flow?.graph as any)?.nodes || []).some((n: any) => n.type === 'topicCall' && n.data?.topicId === t.id)))
      list.push({ id: o.id, type: 'api', name: `${o.method} ${o.spec.basePath}${o.path} · ${o.spec.name}`, topicId: t.id, op: o, hash: sha([o.requestSchema, o.responseSchema, o.spec.status, o.spec.updatedAt, o.flow?.graph]) });
  }
  return { topics, list };
}

// ---------- shared per-run work: every case of a topic run once, with its trace and time
type CaseRun = { id: string; name: string; input: any; exps: any[]; output: any; trace: any[]; ms: number; error?: string };
function runner(userId?: string) {
  const memo = new Map<string, Promise<CaseRun[]>>();
  return (topicId: string) => {
    if (!memo.has(topicId)) memo.set(topicId, (async () => {
      const { runTopic } = await import('./topic-run.js');
      const cases = await prisma.testCase.findMany({ where: { deletedAt: null, targetType: 'topic', targetId: topicId }, orderBy: { createdAt: 'asc' } });
      const out: CaseRun[] = [];
      for (const c of cases) {
        const t0 = Date.now();
        try { const r = await runTopic(topicId, c.input, userId ? { run: { projectId: c.projectId, userId } } : {}); out.push({ id: c.id, name: c.name, input: c.input, exps: (c.expectations as any) || [], output: r.output, trace: r.trace, ms: Date.now() - t0 }); }
        catch (e: any) { out.push({ id: c.id, name: c.name, input: c.input, exps: (c.expectations as any) || [], output: null, trace: [], ms: Date.now() - t0, error: String(e?.message || e) }); }
      }
      return out;
    })());
    return memo.get(topicId)!;
  };
}
const expected = (c: CaseRun, path: string) => { const e = c.exps.find((x: any) => x.kind === 'equals' && String(x.path || '').replace(/^\$\.?/, '') === path); return e ? e.value : undefined; };

// ---------- statistics
function psi(base: number[], cur: number[], bins = 10) {
  if (!base.length || !cur.length) return null;
  const s = [...base].sort((a, b) => a - b); const cuts = Array.from({ length: bins - 1 }, (_, i) => s[Math.floor(((i + 1) * s.length) / bins)]);
  const dist = (xs: number[]) => { const c = new Array(bins).fill(0); for (const x of xs) { let b = 0; while (b < cuts.length && x >= cuts[b]) b++; c[b]++; } return c.map(v => Math.max(v / xs.length, 1e-4)); };
  const a = dist(base), b = dist(cur);
  return a.reduce((t, p, i) => t + (b[i] - p) * Math.log(b[i] / p), 0);
}

// ---------- the suites
type Ctx = { projectId: string; product: string; runs: ReturnType<typeof runner>; cfg: any; prev: any; signoffs: any[]; user: AuthUser; loadtest?: any; drill?: any };
type Suite = { suite: string; team: string; blocking: boolean; run: (a: Artifact, x: Ctx) => Promise<Line[]> };

async function scorecardRows(a: Artifact, x: Ctx, version?: any) {
  const c = contractOf(a.item)!; const ref = x.cfg.referencePath || 'ApplicationScoreLog', past = x.cfg.historyPath || 'ApplicationScoreLog';
  const label = x.cfg.labelPath || 'FinalDecision';
  const rows: { name: string; input: any; result: any; reference: any; history: any; bad: boolean | null }[] = [];
  for (const r of await x.runs(a.topicId!)) {
    // the scorecard's own inputs: the request, plus words the product works out before it (from the product run)
    const input: any = { ...(r.input || {}) };
    for (const w of ((a.item.inputSchema as any)?.words || [])) if (getW(input, w) === undefined && r.output?.[w] !== undefined) input[w] = r.output[w];
    const res = await evaluate(a.item, version ?? (a.pin === 'latest' ? 'latest' : Number(a.pin)), input).catch((e: any) => ({ error: String(e?.message || e) } as any));
    const lv = expected(r, label);
    rows.push({ name: r.name, input, result: res, reference: expected(r, ref), history: expected(r, past), bad: lv === undefined ? null : isReject(lv) });
  }
  return { rows, c };
}

/** Only for a product that is run beside the system it replaces. */
const BESIDE = 'Match with the old system';
const SUITES: Record<string, Suite[]> = {
  scorecard: [
    { suite: 'Reference match', team: TEAMS.RISK, blocking: true, run: async (a, x) => {
      const { rows } = await scorecardRows(a, x);
      const withRef = rows.filter(r => r.reference !== undefined && r.reference !== null && r.reference !== '');
      const bad = withRef.filter(r => r.result?.scorecardId !== String(r.reference));
      return [{ ok: withRef.length > 0 && !bad.length, name: `Scorecard output equals the reference on ${withRef.length - bad.length} of ${withRef.length} cases`,
        detail: withRef.length ? bad.slice(0, 8).map(r => `${r.name}: ${r.result?.scorecardId ?? r.result?.error} (reference ${r.reference})`).join(' · ') || undefined : 'No case has a reference scorecard result' }];
    } },
    { suite: 'Monotonic bins', team: TEAMS.RISK, blocking: true, run: async (a, x) => {
      const lines: Line[] = []; const def: any = a.item.definition || {};
      for (const l of def.lines || []) if (l?.table?.kind === 'points') for (const at of l.table.attrs || []) {
        const bins = (at.bins || []).filter((b: any) => b.when && (b.when.lo != null || b.when.hi != null)).sort((p: any, q: any) => (p.when.lo ?? -Infinity) - (q.when.lo ?? -Infinity));
        if (bins.length < 2) continue;
        const pts = bins.map((b: any) => Number(b.points)); const up = pts.every((p: number, i: number) => !i || p >= pts[i - 1]); const down = pts.every((p: number, i: number) => !i || p <= pts[i - 1]);
        const must = (x.cfg.monotonic || []).includes(at.word);
        lines.push({ ok: up || down || !must, name: `${l.name} · ${at.word}: points ${up ? 'rise' : down ? 'fall' : 'go up and down'} across ${bins.length} bins${must ? '' : ' (not required)'}`, detail: pts.join(', ') });
      }
      // a calculation: move one input over its range on each case and watch the score
      const words: string[] = x.cfg.monotonic || ((a.item.inputSchema as any)?.words || []).filter((w: string) => /score|income/i.test(w));
      const { rows, c } = await scorecardRows(a, x);
      const base = rows.slice(0, 10);
      for (const w of words) {
        const vals = rows.map(r => Number(getW(r.input, w))).filter(v => !isNaN(v)); if (!vals.length) continue;
        const lo = Math.min(...vals), hi = Math.max(...vals); if (lo === hi) continue;
        let breaks = 0; const v = a.pin === 'latest' ? 'latest' : Number(a.pin);
        for (const r of base) {
          let last = -Infinity;
          for (let k = 0; k <= 20; k++) {
            const s = (await evaluate(a.item, v, setW(r.input, w, lo + ((hi - lo) * k) / 20)).catch(() => null))?.score;
            if (typeof s === 'number') { if (s < last - 1e-9) breaks++; last = s; }
          }
        }
        lines.push({ ok: breaks === 0, name: `${c.outputs.score} never falls as ${w} rises (${lo} to ${hi}, ${base.length} cases)`, detail: breaks ? `${breaks} drops` : undefined });
      }
      if (!lines.length) lines.push({ ok: true, name: 'No numeric bins or inputs to check' });
      return lines;
    } },
    { suite: 'Gaps and overlaps', team: TEAMS.RISK, blocking: true, run: async (a, x) => {
      const lines: Line[] = []; const def: any = a.item.definition || {};
      const { tableProblems } = await import('../services/rule-tables.js');
      for (const l of def.lines || []) {
        if (l?.table) { const p = tableProblems(l.table); lines.push({ ok: !p.length, name: `${l.name}: ${p.length ? `${p.length} gaps or overlaps` : 'no gaps or overlaps'}`, detail: p.slice(0, 5).join(' · ') || undefined }); continue; }
        // nested IF thresholds on one word must run one way, or a branch can never be reached
        const chains: Record<string, { op: string; n: number }[]> = {};
        let seg = 0; let lastWord = '';
        for (const m of String(l?.expr || '').matchAll(/IF\(\s*([A-Za-z_][\w.]*)\s*(<=|<|>=|>|=|!=)\s*("[^"]*"|-?\d+(?:\.\d+)?)/g)) {
          // a test on another word (a segment such as product type) starts a new chain of thresholds
          if (m[1] !== lastWord) { seg++; lastWord = m[1]; }
          if (m[2] === '=' || m[2] === '!=' || m[3].startsWith('"')) continue;
          (chains[`${m[1]} ${m[2][0]} #${seg}`] ||= []).push({ op: m[2], n: Number(m[3]) });
        }
        const bad: string[] = [];
        for (const [k, xs] of Object.entries(chains)) if (xs.length > 1) {
          const up = k.split(' ')[1] === '<';
          // a threshold back at or beyond where the chain began is a new chain (the else branch of a segment)
          for (let i = 1, start = xs[0].n; i < xs.length; i++) if (up ? xs[i].n <= start : xs[i].n >= start) start = xs[i].n; else if (up ? xs[i].n < xs[i - 1].n : xs[i].n > xs[i - 1].n) bad.push(`${k.split(' ')[0]} ${xs[i].op} ${xs[i].n} after ${xs[i - 1].op} ${xs[i - 1].n} is never reached`);
        }
        if (Object.values(chains).some(xs => xs.length > 1)) lines.push({ ok: !bad.length, name: `${l.name}: thresholds ${bad.length ? 'overlap' : 'in order, no unreachable band'}`, detail: bad.join(' · ') || undefined });
      }
      const { rows, c } = await scorecardRows(a, x);
      const none = rows.filter(r => c.outputs.band && (r.result?.band == null || r.result?.band === ''));
      lines.push({ ok: !none.length, name: `Every case gets a band (${rows.length - none.length} of ${rows.length})`, detail: none.slice(0, 5).map(r => r.name).join(', ') || undefined });
      return lines;
    } },
    { suite: 'Score distribution', team: TEAMS.RISK, blocking: false, run: async (a, x) => {
      const { rows } = await scorecardRows(a, x);
      const by: Record<string, number> = {}; rows.forEach(r => { const b = String(r.result?.band ?? 'none'); by[b] = (by[b] || 0) + 1; });
      const max = Math.max(0, ...Object.values(by)); const share = rows.length ? max / rows.length : 0; const lim = x.cfg.maxBandShare ?? 0.8;
      const scores = rows.map(r => r.result?.score).filter((s: any) => typeof s === 'number') as number[];
      return [{ ok: share <= lim, name: `Largest band holds ${pct(share)} of cases (limit ${pct(lim)})`, value: by, detail: Object.entries(by).sort().map(([b, n]) => `${b}: ${n}`).join(' · ') },
        { ok: scores.length === rows.length, name: `Scores from ${scores.length ? Math.round(Math.min(...scores)) : '—'} to ${scores.length ? Math.round(Math.max(...scores)) : '—'}, median ${scores.length ? Math.round([...scores].sort((p, q) => p - q)[Math.floor(scores.length / 2)]) : '—'}` }];
    } },
    { suite: 'Statistics', team: TEAMS.MV, blocking: true, run: async (a, x) => {
      const t = { ks: x.cfg.ksMin ?? 0.2, gini: x.cfg.giniMin ?? 0.3, psi: x.cfg.psiMax ?? 0.25, backtest: x.cfg.backtestMin ?? 0.95 };
      const { rows } = await scorecardRows(a, x);
      const lab = rows.filter(r => r.bad !== null && typeof r.result?.score === 'number');
      const { ks, auc } = ksAuc(lab.map(r => r.result.score), lab.map(r => !!r.bad));
      const gini = auc == null ? null : 2 * auc - 1;
      // baseline: the version before the one in the release (or the same version when there is only one)
      const vs = await prisma.ruleVersion.findMany({ where: { ruleId: a.item.id, status: 'PUBLISHED' as any }, orderBy: { version: 'desc' } });
      const inRel = a.pin === 'latest' ? vs[0]?.version : Number(a.pin); const baseV = vs.find(v => v.version < (inRel ?? 0))?.version ?? inRel;
      const baseRows = baseV === inRel ? rows : (await scorecardRows(a, x, baseV)).rows;
      const p = psi(baseRows.map(r => r.result?.score).filter((s: any) => typeof s === 'number'), rows.map(r => r.result?.score).filter((s: any) => typeof s === 'number'));
      const withRef = rows.filter(r => r.history != null && r.history !== '');
      const agree = withRef.filter(r => String(r.result?.band) === String(r.history).split(':')[0]).length;
      return [
        { ok: ks != null && ks >= t.ks, name: `KS ${ks == null ? '—' : ks.toFixed(3)} (at least ${t.ks})`, detail: `${lab.length} cases with an outcome, ${lab.filter(r => r.bad).length} rejected` },
        { ok: gini != null && gini >= t.gini, name: `Gini ${gini == null ? '—' : gini.toFixed(3)} · AUC ${auc == null ? '—' : auc.toFixed(3)} (Gini at least ${t.gini})` },
        { ok: p != null && p <= t.psi, name: `PSI ${p == null ? '—' : p.toFixed(4)} vs v${baseV} (at most ${t.psi})` },
        { ok: withRef.length > 0 && agree / withRef.length >= t.backtest, name: `Backtest: band agrees with history on ${agree} of ${withRef.length} cases (at least ${pct(t.backtest)})` },
      ];
    } },
    { suite: 'Approval', team: TEAMS.MV, blocking: true, run: async (a) => {
      const v = a.pin === 'latest' ? await prisma.ruleVersion.findFirst({ where: { ruleId: a.item.id, status: 'PUBLISHED' as any }, orderBy: { version: 'desc' } }) : await prisma.ruleVersion.findFirst({ where: { ruleId: a.item.id, version: Number(a.pin) } });
      const by = (v?.changeStats as any)?.approvedBy;
      return [{ ok: String(v?.status) === 'PUBLISHED', name: `Version ${v?.version ?? a.pin} in this release is ${String(v?.status) === 'PUBLISHED' ? `approved${by ? ` by ${by}` : ' (first version, moved from the product)'}` : 'not approved by Model Validation'}` },
        { ok: a.pin !== 'latest', name: a.pin === 'latest' ? 'Product follows the latest version (pin a version)' : `Product pins version ${a.pin}` }];
    } },
  ],
  topic: [
    { suite: 'Expected results', team: TEAMS.CP, blocking: true, run: async (a, x) => {
      const r = await (await import('./testing.js')).runForTarget('topic', a.id, undefined, x.user.userId);
      const failed = r.results.filter((x: any) => !x.pass);
      return [{ ok: r.total > 0 && !failed.length, name: `${r.passed} of ${r.total} cases give the expected result on every field`, detail: failed.slice(0, 6).map((x: any) => `${x.name}: ${(x.checks || []).filter((c: any) => !c.ok).slice(0, 2).map((c: any) => c.message).join('; ')}`).join(' · ') || undefined }];
    } },
    { suite: 'Rule line coverage', team: TEAMS.CP, blocking: true, run: async (a, x) => {
      const runs = await x.runs(a.id); const lines: Line[] = []; const min = x.cfg.coverageMin ?? 1;
      const rules = await prisma.rule.findMany({ where: { topicId: a.id, type: 'DECISION_TABLE' as any, status: { not: 'ARCHIVED' as any } }, orderBy: { name: 'asc' } });
      let all = 0, hit = 0; const today = rules[0] ? dayIn(await zoneOf(rules[0].projectId)).getTime() : 0;
      for (const r of rules) {
        const table: any[] = (r.definition as any)?.rules || [];
        const seen = new Set<number>(); for (const c of runs) for (const t of c.trace || []) if (t.id === r.id) (t.lines || []).forEach((k: number) => seen.add(k));
        // a line that is over needs no case any more; one that starts later does, with a decision date of its own
        const need = table.map((_, i) => i + 1).filter(i => seen.has(i) || !(isOver(r.definition, today) || isOver(table[i - 1], today))), n = need.length; if (!n) continue;
        all += n; hit += seen.size;
        const miss = need.filter(i => !seen.has(i));
        lines.push({ ok: seen.size / n >= min, name: `${r.name}: ${seen.size} of ${n} lines hit by a case`, detail: miss.length ? `Never hit: line ${miss.slice(0, 12).join(', ')}${miss.length > 12 ? '…' : ''}` : undefined });
      }
      lines.unshift({ ok: !all || hit / all >= min, name: `Coverage ${all ? pct(hit / all) : '—'} of decision lines (${hit} of ${all}, target ${pct(min)})` });
      return lines;
    } },
    { suite: 'Regression', team: TEAMS.CP, blocking: true, run: async (a, x) => {
      const before: string[] = x.prev?.passing?.[a.id] || [];
      const now = await prisma.testCase.findMany({ where: { deletedAt: null, targetType: 'topic', targetId: a.id }, select: { id: true, name: true, lastStatus: true } });
      const broke = now.filter(c => before.includes(c.id) && c.lastStatus !== 'PASS');
      return [{ ok: !broke.length, name: before.length ? `${before.length - broke.length} of ${before.length} cases that passed last time still pass` : 'First run: today\'s passing cases become the regression set', detail: broke.slice(0, 8).map(c => c.name).join(', ') || undefined }];
    } },
    { suite: 'Impact', team: TEAMS.APPROVER, blocking: true, run: async (a, x) => {
      const runs = await x.runs(a.id);
      const outcome = (o: any) => String(o?.outcome ?? o?.FinalDecision ?? '');
      const now: Record<string, string> = Object.fromEntries(runs.map(r => [r.id, outcome(r.output)]));
      const was: Record<string, string> = x.prev?.outcomes?.[a.id] || now;
      const rate = (m: Record<string, string>) => { const v = Object.values(m); return v.length ? v.filter(s => /^approve/i.test(s)).length / v.length : 0; };
      const changed = runs.filter(r => was[r.id] !== undefined && was[r.id] !== now[r.id]);
      const h = sha(now);
      const signed = x.signoffs.find(s => s.suite === 'Impact' && s.artifact === a.id && s.hash === h);
      return [
        { ok: true, name: `Approval rate ${pct(rate(was))} before, ${pct(rate(now))} now · ${changed.length} cases changed outcome`, value: { before: rate(was), after: rate(now), changed: changed.map(r => ({ name: r.name, before: was[r.id], after: now[r.id] })) }, detail: changed.slice(0, 8).map(r => `${r.name}: ${was[r.id]} → ${now[r.id]}`).join(' · ') || undefined },
        { ok: !!signed, name: signed ? `Signed off by ${signed.by} on ${new Date(signed.at).toISOString().slice(0, 10)}` : 'Waiting for Policy Approver to sign off this impact', value: { hash: h } },
      ];
    } },
    { suite: 'API contract', team: TEAMS.ARCH, blocking: true, run: async (a, x) => {
      const ops = (await artifactsOf(x.projectId, x.product)).list.filter(o => o.type === 'api' && o.topicId === a.id);
      if (!ops.length) return [{ ok: false, name: 'No decision API serves this product (Expose as API on the product)' }];
      const runs = await x.runs(a.id); const lines: Line[] = [];
      for (const o of ops) {
        const req = o.op.requestSchema || {}, res = o.op.responseSchema || {};
        const inBad = runs.filter(r => schemaErrors(req, r.input).length); const outBad = runs.filter(r => r.output && schemaErrors(res, r.output).length);
        lines.push({ ok: String(o.op.spec.status).toUpperCase() === 'PUBLISHED', name: `${o.name}: ${String(o.op.spec.status).toLowerCase()}` });
        lines.push({ ok: !inBad.length, name: `${runs.length - inBad.length} of ${runs.length} case requests match the OpenAPI request schema`, detail: inBad.slice(0, 3).map(r => `${r.name}: ${schemaErrors(req, r.input).slice(0, 2).join('; ')}`).join(' · ') || undefined });
        lines.push({ ok: !outBad.length, name: `${runs.length - outBad.length} of ${runs.length} responses match the OpenAPI response schema`, detail: outBad.slice(0, 3).map(r => `${r.name}: ${schemaErrors(res, r.output).slice(0, 2).join('; ')}`).join(' · ') || undefined });
      }
      return lines;
    } },
    { suite: 'Integration with mocks', team: TEAMS.ARCH, blocking: true, run: async (a, x) => {
      const rules = await prisma.rule.findMany({ where: { topicId: a.id, status: { not: 'ARCHIVED' as any } } });
      const deps = rules.filter(r => ['MODEL_CALL', 'LOOKUP', 'AI_AGENT', 'SCRIPT'].includes(String(r.type)));
      const first = (await x.runs(a.id))[0]; if (!first) return [{ ok: false, name: 'No case to run' }];
      const { runTopic, standIn } = await import('./topic-run.js'); const lines: Line[] = [];
      if (!deps.length) {
        const r = await runTopic(a.id, first.input).catch((e: any) => ({ error: e.message } as any));
        lines.push({ ok: !r.error && !(r.trace || []).some((s: any) => s.error), name: `No live calls in the product: bureau, database and model data arrive in the request; ${first.name} runs end to end` });
      }
      for (const d of deps) {
        // the dependency answers from a mock: the values it gave on the first case
        const step = (first.trace || []).find((s: any) => s.id === d.id);
        const mock = standIn({ gives: Object.fromEntries(Object.entries(step?.output || {}).filter(([k]) => !k.startsWith('_'))) });
        const r = await runTopic(a.id, first.input, { overrides: { [d.id]: mock } }).catch((e: any) => ({ error: e.message } as any));
        lines.push({ ok: !r.error && !(r.trace || []).some((s: any) => s.error), name: `${d.name} (${String(d.type).toLowerCase()}) mocked: ${r.error ? r.error : 'the product completes'}` });
      }
      return lines;
    } },
    { suite: 'Resilience', team: TEAMS.ARCH, blocking: true, run: async (a, x) => {
      const first = (await x.runs(a.id))[0]; if (!first) return [{ ok: false, name: 'No case to run' }];
      const limit = x.cfg.timeoutMs ?? 2000; const { runTopic, standIn } = await import('./topic-run.js');
      const timed = async (input: any, overrides?: any) => { const t0 = Date.now(); const r: any = await Promise.race([runTopic(a.id, input, { overrides }).catch((e: any) => ({ error: e.message })), new Promise(res => setTimeout(() => res({ timeout: true }), limit))]); return { r, ms: Date.now() - t0 }; };
      // bureau data missing (bureau down): the product still answers, within the time limit
      const noBureau = Object.fromEntries(Object.entries(first.input || {}).filter(([k]) => !/^CreditBureau\./i.test(k)));
      const b = await timed(noBureau); const noBureauFails = failedSteps(b.r.trace).map(s => s.step);
      // one step failing (a dependency throwing): the run ends in time and names it; the API then gives an error, not a decision
      const scoreStep = (first.trace || []).find((s: any) => /score/i.test(s.name || '')) || (first.trace || [])[0];
      const f = scoreStep ? await timed(first.input, { [scoreStep.id]: standIn({ fails: 'Stopped by the check' }) }) : null;
      return [
        { ok: !b.r.timeout && !b.r.error && b.r.output !== undefined, name: `Bureau data missing: answers in ${b.ms} ms (limit ${limit} ms)${!b.r.output ? '' : noBureauFails.length ? `; the API gives an error and no decision (${noBureauFails.join(', ')} failed)` : ` with ${b.r.output.outcome ?? 'an outcome'}`}`, detail: b.r.error || (b.r.timeout ? 'timed out' : undefined) },
        ...(f ? [{ ok: !f.r.timeout && !f.r.error && (f.r.trace || []).some((s: any) => s.error && s.id === scoreStep.id), name: `${scoreStep.name} stopped on purpose: ${f.r.timeout ? 'the run does not end in time' : (f.r.trace || []).some((s: any) => s.error && s.id === scoreStep.id) ? `the run ends in ${f.ms} ms and names it` : 'the run does not name it'}`, detail: f.r.error || (f.r.timeout ? 'timed out' : undefined) }] : []),
      ];
    } },
    { suite: 'Security', team: TEAMS.ARCH, blocking: true, run: async (a, x) => {
      const ops = (await artifactsOf(x.projectId, x.product)).list.filter(o => o.type === 'api' && o.topicId === a.id);
      if (!ops.length) return [{ ok: false, name: 'No decision API to check' }];
      const port = process.env.PORT || '4000'; const lines: Line[] = [];
      for (const o of ops) {
        const s = o.op.spec; const url = `/api/${s.project?.workspace?.slug ? s.project.workspace.slug + '/' : ''}${s.basePath}/v${s.version}${o.op.path}`;
        if (String(s.status).toUpperCase() !== 'PUBLISHED') { lines.push({ ok: false, name: `${o.name} is not published: the key check runs once it is live`, detail: url }); continue; }
        const call = async (headers: any) => { try { const r = await fetch(`http://127.0.0.1:${port}${url}`, { method: o.op.method, headers: { 'Content-Type': 'application/json', ...headers }, body: '{}' }); return r.status; } catch (e: any) { return String(e?.message || e); } };
        const none = await call({}); const wrong = await call({ 'X-API-Key': 'xr_wrong_key_for_gate_check' });
        lines.push({ ok: none === 401 || none === 403, name: `No key → ${none} (denied expected)`, detail: url });
        lines.push({ ok: wrong === 401 || wrong === 403, name: `Wrong key → ${wrong} (denied expected)` });
      }
      return lines;
    } },
    { suite: 'Performance', team: TEAMS.OPS, blocking: true, run: async (a, x) => {
      const runs = (await x.runs(a.id)).map(r => r.ms).sort((p, q) => p - q);
      const p95 = runs.length ? runs[Math.min(runs.length - 1, Math.floor(runs.length * 0.95))] : null; const lim = x.cfg.p95Ms ?? 500;
      const lt = x.loadtest;
      return [{ ok: p95 != null && p95 <= lim, name: `In-process p95 ${p95 ?? '—'} ms over ${runs.length} cases (limit ${lim} ms)` },
        lt ? { ok: Number(lt.p95) <= (x.cfg.loadP95Ms ?? 1000) && Number(lt.errorRate ?? 0) <= (x.cfg.loadErrorRate ?? 0.01), name: `Load test ${lt.rate ?? ''}/s for ${lt.duration ?? ''}: p95 ${lt.p95} ms, errors ${pct(Number(lt.errorRate ?? 0))} (recorded ${new Date(lt.at).toISOString().slice(0, 10)} by ${lt.by})`, detail: lt.link }
          : { ok: false, name: 'No load test result recorded for this release (tools/loadtest, then Record load test)' }];
    } },
    { suite: 'Smoke after promote', team: TEAMS.OPS, blocking: true, run: async (a, x) => {
      const first = (await x.runs(a.id))[0]; if (!first) return [{ ok: false, name: 'No case to run' }];
      const { runTopic } = await import('./topic-run.js'); const t0 = Date.now();
      const r: any = await runTopic(a.id, first.input, { cacheMs: 5000 }).catch((e: any) => ({ error: e.message }));
      return [{ ok: !r.error && r.output?.outcome !== undefined, name: `${first.name} through the live path: ${r.error || r.output?.outcome || 'no outcome'} in ${Date.now() - t0} ms` }];
    } },
    { suite: 'Rollback drill', team: TEAMS.OPS, blocking: false, run: async (_a, x) => {
      const rel = await prisma.release.findMany({ where: { projectId: x.projectId }, orderBy: { createdAt: 'desc' }, take: 5 });
      const drill = x.drill;
      return [{ ok: rel.length >= 1, name: rel.length ? `${rel.length} earlier release${rel.length > 1 ? 's' : ''} to roll back to (latest ${rel[0].name})` : 'No earlier release to roll back to' },
        { ok: !!drill, name: drill ? `Rollback drill recorded ${new Date(drill.at).toISOString().slice(0, 10)} by ${drill.by}${drill.note ? `: ${drill.note}` : ''}` : 'No rollback drill recorded' }];
    } },
    { suite: BESIDE, team: TEAMS.CP, blocking: false, run: async (a, x) => {
      const m = await (await import('./shadow.js')).matchNow(a.id); if (!m) return [{ ok: false, name: 'Not run beside another system' }];
      const least = x.cfg.shadowRequestsMin ?? 100, target = x.cfg.shadowMatchMin ?? 0.95; const about = [m.release && `answered by the live release ${m.release}`, m.since && `compared since ${m.since.toISOString().slice(0, 16).replace('T', ' ')} UTC`, m.older && `${m.older} answered by an earlier version, not counted`].filter(Boolean).join('; ');
      return [{ ok: m.total > 0 && m.total >= least, name: `${m.total} request${m.total === 1 ? '' : 's'} answered by what is approved now (at least ${least})`, ...(about && { detail: about }) },
        ...(m.total ? [{ ok: m.right / m.total >= target, name: `${pct(m.right / m.total)} the same as the old system, or accepted by a person (target ${pct(target)})`, value: m.right / m.total }] : [])];
    } },
    { suite: 'Evidence report', team: TEAMS.AUDIT, blocking: false, run: async () => [{ ok: true, name: 'Evidence report kept with this run (checks, versions, approvals, who ran it)' }] },
  ],
  api: [],
};

const suitesOf = (a: Artifact): Suite[] => (SUITES[a.type] || []).filter(su => su.suite !== BESIDE || a.beside);

// ---------- the thresholds the checks read (x.cfg.*): each belongs to the team that owns its check
type Limit = { key: string; suite: string; name: string; kind: 'number' | 'text' | 'list'; unit: string; standard: number | string | null; max?: number };
const LIMITS: Limit[] = [
  { key: 'referencePath', suite: 'Reference match', name: 'Reference result is in', kind: 'text', unit: 'field', standard: 'ApplicationScoreLog' },
  { key: 'monotonic', suite: 'Monotonic bins', name: 'Score must rise with', kind: 'list', unit: 'fields', standard: null },
  { key: 'maxBandShare', suite: 'Score distribution', name: 'Largest band, at most', kind: 'number', unit: '%', standard: 0.8, max: 1 },
  { key: 'ksMin', suite: 'Statistics', name: 'KS, at least', kind: 'number', unit: '0 to 1', standard: 0.2, max: 1 },
  { key: 'giniMin', suite: 'Statistics', name: 'Gini, at least', kind: 'number', unit: '0 to 1', standard: 0.3, max: 1 },
  { key: 'psiMax', suite: 'Statistics', name: 'PSI, at most', kind: 'number', unit: '', standard: 0.25 },
  { key: 'backtestMin', suite: 'Statistics', name: 'Same band as history, at least', kind: 'number', unit: '%', standard: 0.95, max: 1 },
  // its own field, not the one of Reference match: another team sets that one
  { key: 'historyPath', suite: 'Statistics', name: 'Band in history is in', kind: 'text', unit: 'field', standard: 'ApplicationScoreLog' },
  { key: 'labelPath', suite: 'Statistics', name: 'Outcome is in', kind: 'text', unit: 'field', standard: 'FinalDecision' },
  { key: 'coverageMin', suite: 'Rule line coverage', name: 'Rule lines hit by a case, at least', kind: 'number', unit: '%', standard: 1, max: 1 },
  { key: 'shadowMatchMin', suite: BESIDE, name: 'Same as the old system, at least', kind: 'number', unit: '%', standard: 0.95, max: 1 },
  { key: 'shadowRequestsMin', suite: BESIDE, name: 'Requests compared, at least', kind: 'number', unit: 'requests', standard: 100 },
  { key: 'timeoutMs', suite: 'Resilience', name: 'Answer when something is down, within', kind: 'number', unit: 'ms', standard: 2000 },
  { key: 'p95Ms', suite: 'Performance', name: 'p95 of the cases, at most', kind: 'number', unit: 'ms', standard: 500 },
  { key: 'loadP95Ms', suite: 'Performance', name: 'p95 in the load test, at most', kind: 'number', unit: 'ms', standard: 1000 },
  { key: 'loadErrorRate', suite: 'Performance', name: 'Errors in the load test, at most', kind: 'number', unit: '%', standard: 0.01, max: 1 },
];
const ownerOf = (suite: string) => Object.values(SUITES).flat().find(s => s.suite === suite)?.team;
/** What one check reads of the thresholds: another value means its last result no longer counts. */
const readBy = (cfg: any, suite: string) => sha([LIMITS.filter(l => l.suite === suite).map(l => cfg?.[l.key] ?? l.standard), cfg?.blocking?.[suite] ?? null]);
const movedLimits = (s: { run: any; cfg: any }, list: Artifact[]) => !!s.run && list.some(a => suitesOf(a).some(su => readBy(s.run.limits, su.suite) !== readBy(s.cfg, su.suite)));
/** The thresholds after a change and the teams that own what is in it. An empty value goes back to the standard one. */
function changeLimits(cur: any, values: any) {
  if (!values || typeof values !== 'object' || Array.isArray(values) || !Object.keys(values).length) throw new ValidationError('Name the thresholds to change');
  const next: any = { ...cur }; const changed: Record<string, { from: any; to: any }> = {}; const owners = new Set<string>();
  const put = (at: any, k: string, name: string, to: any) => { const from = at[k] ?? null; if (to === null) delete at[k]; else at[k] = to; if (JSON.stringify(from) !== JSON.stringify(to)) changed[name] = { from, to }; };
  for (const [k, v] of Object.entries<any>(values)) {
    if (k === 'blocking') {                                                     // does a check stop a release: said per check, by its team
      if (!v || typeof v !== 'object' || Array.isArray(v) || !Object.keys(v).length) throw new ValidationError('blocking names checks, each true or false');
      next.blocking = { ...(cur?.blocking || {}) };
      for (const [suite, on] of Object.entries<any>(v)) {
        const team = ownerOf(suite); if (!team) throw new ValidationError(`There is no check ${suite}`);
        if (on !== null && typeof on !== 'boolean') throw new ValidationError(`${suite}: blocking is true or false`);
        owners.add(team); put(next.blocking, suite, `blocking ${suite}`, on);
      }
      continue;
    }
    const l = LIMITS.find(x => x.key === k); if (!l) throw new ValidationError(`There is no threshold ${k}. Thresholds: ${LIMITS.map(x => x.key).join(', ')}`);
    const bad = (say: string) => new ValidationError(`${l.suite}, ${l.name}: ${say}`); let to = v;
    if (v === null || v === '' || (Array.isArray(v) && !v.length)) to = null;
    else if (l.kind === 'number') { if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || (l.max != null && v > l.max)) throw bad(l.max != null ? `give a number from 0 to ${l.max}` : 'give a number, 0 or more'); }
    else if (l.kind === 'list') { if (!Array.isArray(v) || v.some(x => typeof x !== 'string' || !x.trim())) throw bad('give a list of field names'); to = v.map(x => x.trim()); }
    else { if (typeof v !== 'string' || !v.trim()) throw bad('give a field name'); to = v.trim(); }
    owners.add(ownerOf(l.suite)!); put(next, k, k, to);
  }
  return { next, changed, owners: [...owners] };
}

/** A small JSON-schema check: types and required fields, nested objects. */
function schemaErrors(s: any, v: any, at = '$'): string[] {
  if (!s || typeof s !== 'object' || v === undefined) return [];
  if (v === null) return s.nullable || !s.type ? [] : [`${at} is null`];
  const t = s.type; const out: string[] = [];
  const is = t === 'object' ? typeof v === 'object' && !Array.isArray(v) : t === 'array' ? Array.isArray(v) : t === 'integer' ? Number.isInteger(v) : t === 'number' ? typeof v === 'number' : t === 'string' ? typeof v === 'string' : t === 'boolean' ? typeof v === 'boolean' : true;
  if (!is) return [`${at} is ${Array.isArray(v) ? 'array' : typeof v}, schema says ${t}`];
  if (t === 'object') { for (const r of s.required || []) if (!(r in v)) out.push(`${at}.${r} missing`); for (const [k, p] of Object.entries<any>(s.properties || {})) out.push(...schemaErrors(p, v[k], `${at}.${k}`)); }
  if (t === 'array' && s.items) v.slice(0, 20).forEach((x: any, i: number) => out.push(...schemaErrors(s.items, x, `${at}[${i}]`)));
  return out;
}

/** The product a team's limit is about: the page may name a product without one by its id, and that belongs to no team in particular. */
const limitOf = async (projectId: string, product: string) => { const t = await prisma.topic.findFirst({ where: { projectId, deletedAt: null, id: product }, select: { product: true } }); return t ? t.product : product; };
const labelsOf = async (projectId: string) => (await import('./teams.js')).teamLabels(await wsOf(projectId));

// ---------- state in the audit log
async function wsOf(projectId: string) { return (await prisma.project.findUnique({ where: { id: projectId }, select: { workspaceId: true } }))!.workspaceId; }
async function latest(action: string, k: string, take = 1) {
  return prisma.auditLog.findMany({ where: { action, resource: 'product', resourceId: k }, orderBy: { createdAt: 'desc' }, take });
}
/** One entry of the gate, with the project and the person's teams so the audit trail of the project shows it. The state is read back from these, so a failed write is an error. */
async function note(projectId: string, product: string, user: AuthUser, action: string, details: any) {
  const ws = await wsOf(projectId); const teams = await (await import('../services/access.service.js')).teamNames(ws, user);
  const fix = await (await import('../services/breakglass.service.js')).activeSession(ws, user.userId).catch(() => null);
  await prisma.auditLog.create({ data: { workspaceId: ws, userId: user.userId, action, resource: 'product', resourceId: key(projectId, product),
    details: { ...details, by: user.email, projectId, product, ...(teams.length && { teams }), ...(fix && { fixSession: fix.id, reason: fix.reason, ticket: fix.ticket || null }) } as any } });
}
async function state(projectId: string, product: string) {
  const k = key(projectId, product);
  const [run] = await latest('gate.run', k);
  const set: any = (await latest('gate.config', k))[0]?.details || {}; const cfg: any = set.limits || { ...set, ...(set.referencePath && { historyPath: set.referencePath }) };   // older entries hold the thresholds bare, with one field for both
  const signoffs = (await latest('gate.signoff', k, 50)).map(r => ({ ...(r.details as any), at: r.createdAt }));
  const loadtest = (await latest('gate.loadtest', k))[0]; const drill = (await latest('gate.drill', k))[0];
  return { run: run ? { ...(run.details as any), at: run.createdAt } : null, cfg, signoffs,
    loadtest: loadtest ? { ...(loadtest.details as any), at: loadtest.createdAt } : null, drill: drill ? { ...(drill.details as any), at: drill.createdAt } : null };
}

function summary(results: SuiteResult[]) {
  const failing = results.filter(r => r.blocking && !r.ok);
  const teams = Array.from(new Set(failing.map(r => r.team)));
  return { ready: results.length > 0 && !failing.length, blockingFailed: failing.length, teams, checks: results.reduce((n, r) => n + r.lines.length, 0), passed: results.reduce((n, r) => n + r.lines.filter(l => l.ok).length, 0) };
}

/** The checks are followed by the product's people, by those who release and by every team that answers for one of them. */
async function assertFollows(projectId: string, product: string, user: AuthUser) {
  if (await maySeeAny(projectId, user, GO_LIVE_AREAS, { product })) return;
  if (!(await teamsFor(user, projectId, await limitOf(projectId, product))).length) throw new ForbiddenError('Your team cannot view the go-live checks of this product');
}
/** The gate for a product: the last run, the release's artifacts and what changed since. */
export async function gate(projectIdOrSlug: string, product: string, user: AuthUser) {
  const p = await assertProjectAccess(projectIdOrSlug, user); await assertFollows(p.id, product, user);
  return standOf(p.id, product, user);
}
/** The same without the question who asks: after a run, which is open to everyone who can open the project. */
async function standOf(projectId: string, product: string, user: AuthUser) {
  const p = await assertProjectAccess(projectId, user);
  const { list } = await artifactsOf(p.id, product);
  const s = await state(p.id, product);
  const results0: SuiteResult[] = s.run?.results || [];
  const changed = list.filter(a => s.run?.hashes?.[a.id] !== a.hash).map(a => a.id);
  // the gate's roles shown with this organization's team names
  const L = await (await import('./teams.js')).teamLabels(p.workspaceId);
  const results: SuiteResult[] = results0.map((r: any) => ({ ...r, team: L[r.team] || r.team }));
  // who only reads the project changes no threshold and records no result; a sign-off is asked of the team alone (record)
  const writes = await assertProjectAccess(p.id, user, 'write').then(() => true, () => false);
  const acts = (await teamsFor(user, p.id, await limitOf(p.id, product))).filter(t => writes || t !== TEAMS.OPS);
  // the thresholds of the checks this release has; `mine` = this person may change it, as record() decides
  const limits = LIMITS.filter(l => list.some(a => suitesOf(a).some(su => su.suite === l.suite))).map(l => { const team = ownerOf(l.suite)!;
    return { key: l.key, suite: l.suite, name: l.name, kind: l.kind, unit: l.unit, standard: l.standard, max: l.max ?? null, value: s.cfg[l.key] ?? null, team: L[team] || team, mine: writes && acts.includes(team as any) }; });
  return { projectId: p.id, product, artifacts: list.map(a => ({ id: a.id, type: a.type, name: a.name, changed: changed.includes(a.id), pin: a.pin ?? null })),
    lastRun: s.run ? { at: s.run.at, by: s.run.by, ms: s.run.ms, rerun: s.run.rerun } : null, results, ...summary(results), stale: changed.length > 0 || !s.run || movedLimits(s, list),
    signoffs: s.signoffs, loadtest: s.loadtest, drill: s.drill, config: s.cfg, limits, myTeams: acts.map(t => L[t] || t),
    submitted: (await latest('gate.submitted', key(p.id, product)))[0]?.createdAt ?? null, running: running.has(key(p.id, product)), runError: lastError.get(key(p.id, product)) || null };
}

const running = new Map<string, Promise<any>>(); const lastError = new Map<string, string>();
type RunAsk = { projectId: string; product: string; all?: boolean; only?: string[]; wait?: boolean };
/** Run the checks: they run the cases for real, so a product that writes or sends asks for the right a test run asks for. */
export async function run(data: RunAsk, user: AuthUser) {
  const p = await assertProjectAccess(data.projectId, user); const { mayRunTests } = await import('./reach-out.js');
  for (const a of (await artifactsOf(p.id, data.product)).list) if (a.type === 'topic') await mayRunTests('topic', a.id, p.id, user);
  return runNow(data, user);
}
/** The checks after a sign-off or a recorded result: whoever gave it may only read, and then nothing is sent. */
export async function runQuietly(data: RunAsk, user: AuthUser) {
  const p = await assertProjectAccess(data.projectId, user); const { mayRunTests, rehearse } = await import('./reach-out.js'); let may = true;
  for (const a of (await artifactsOf(p.id, data.product)).list) if (a.type === 'topic') may &&= await mayRunTests('topic', a.id, p.id, user).then(() => true, () => false);
  return may ? runNow(data, user) : rehearse(new Set(), () => runNow(data, user));
}
/** Artifacts whose hash did not change keep their last results unless `all`. */
async function runNow(data: RunAsk, user: AuthUser) {
  const p = await assertProjectAccess(data.projectId, user);
  const k = key(p.id, data.product);
  // the run goes on in the background; the page asks for the gate until running is false
  if (running.has(k)) return standOf(p.id, data.product, user);
  lastError.delete(k);
  const job = (async () => {
    const t0 = Date.now();
    const { list } = await artifactsOf(p.id, data.product);
    const s = await state(p.id, data.product);
    const prev: SuiteResult[] = s.run?.results || [];
    const x: any = { projectId: p.id, product: data.product, runs: runner(user.userId), cfg: s.cfg, prev: s.run, signoffs: s.signoffs, user, loadtest: s.loadtest, drill: s.drill };
    const results: SuiteResult[] = []; const rerun: string[] = []; const ranAll = new Set<string>();
    // topics first: the regression and impact suites read the case results the expected-results suite writes
    for (const a of [...list.filter(a => a.type === 'topic'), ...list.filter(a => a.type !== 'topic')]) {
      const fresh = data.all || (data.only ? data.only.includes(a.id) : s.run?.hashes?.[a.id] !== a.hash);
      let again = fresh;
      for (const su of suitesOf(a)) {
        const old = prev.find(r => r.artifact === a.id && r.suite === su.suite);
        // sign-offs, recorded results, the regression set and the requests beside the old system are read fresh every time
        const always = ['Impact', 'Performance', 'Rollback drill', 'Regression', BESIDE].includes(su.suite);
        const moved = readBy(s.run?.limits, su.suite) !== readBy(s.cfg, su.suite);   // a new threshold is held against this check again
        if (!fresh && !always && old && !moved) { results.push({ ...old, reused: true }); continue; }
        again ||= moved;
        const t1 = Date.now(); let lines: Line[];
        try { lines = await su.run(a, x); } catch (e: any) { lines = [{ ok: false, name: `The check could not run: ${String(e?.message || e)}` }]; }
        const blocking = (s.cfg.blocking || {})[su.suite] ?? su.blocking;
        results.push({ key: `${a.id}:${su.suite}`, artifact: a.id, artifactType: a.type, artifactName: a.name, team: su.team, suite: su.suite, blocking, lines, ok: lines.every(l => l.ok), ms: Date.now() - t1, at: new Date().toISOString() });
      }
      if (fresh) ranAll.add(a.id); if (again) rerun.push(a.name);
    }
    // the regression set and the outcomes for the next impact view
    const passing: Record<string, string[]> = { ...(s.run?.passing || {}) }; const outcomes: Record<string, any> = { ...(s.run?.outcomes || {}) };
    for (const a of list.filter(a => a.type === 'topic')) {
      passing[a.id] = (await prisma.testCase.findMany({ where: { deletedAt: null, targetType: 'topic', targetId: a.id, lastStatus: 'PASS' }, select: { id: true } })).map(c => c.id);
      if (ranAll.has(a.id)) outcomes[a.id] = Object.fromEntries((await x.runs(a.id)).map((r: CaseRun) => [r.id, String(r.output?.outcome ?? r.output?.FinalDecision ?? '')]));
    }
    const { teams: toFix, ...sum } = summary(results);                          // `teams` of an entry are the person's
    await note(p.id, data.product, user, 'gate.run', { ms: Date.now() - t0, rerun, hashes: Object.fromEntries(list.map(a => [a.id, a.hash])), limits: s.cfg, results, passing, outcomes, toFix, ...sum });
    return standOf(p.id, data.product, user);
  })();
  running.set(k, job);
  job.catch((e: any) => lastError.set(k, String(e?.message || e))).finally(() => running.delete(k));
  if (data.wait) { await job.catch(() => null); }
  return standOf(p.id, data.product, user);
}

/** Sign off (Policy Approver: the impact as it is now), record a load test or a rollback drill (Ops), set thresholds (owning team). */
export async function record(data: { projectId: string; product: string; kind: 'signoff' | 'loadtest' | 'drill' | 'config'; artifact?: string; suite?: string; values?: any; note?: string }, user: AuthUser) {
  // a sign-off is an approver's, who may only read here; the others change what the checks say, as any change of the project
  const p = await assertProjectAccess(data.projectId, user, data.kind === 'signoff' ? 'read' : 'write');
  // only these four: the kind becomes the name of the entry, and gate.run or gate.submitted are not for writing by hand
  if (!['signoff', 'loadtest', 'drill', 'config'].includes(data.kind)) throw new ValidationError('kind is signoff, loadtest, drill or config');
  let details: any; const L = await labelsOf(p.id); const of = await limitOf(p.id, data.product);
  if (data.kind === 'signoff') {
    if (!(await hasTeam(user, p.id, TEAMS.APPROVER, of))) throw new ForbiddenError(`Only ${L[TEAMS.APPROVER]} signs off the impact${of ? ` of ${of}` : ''}`);
    const s = await state(p.id, data.product);
    const r = (s.run?.results || []).find((x: any) => x.artifact === data.artifact && x.suite === 'Impact');
    if (!r) throw new ValidationError('Run the checks first');
    details = { suite: 'Impact', artifact: data.artifact, hash: r.lines[1]?.value?.hash, note: data.note };
  } else if (data.kind === 'loadtest' || data.kind === 'drill') {
    if (!(await hasTeam(user, p.id, TEAMS.OPS, of))) throw new ForbiddenError(`Only ${L[TEAMS.OPS]} records load tests and rollback drills${of ? ` of ${of}` : ''}`);
    if (data.kind === 'loadtest' && !(Number(data.values?.p95) > 0)) throw new ValidationError('Give the p95 of the load test in milliseconds');
    // who, where and for which team is written by the server alone
    details = { ...Object.fromEntries(Object.entries(data.values || {}).filter(([x]) => !['teams', 'fixSession', 'actAs', 'testingMode', 'at'].includes(x))), note: data.note };
  } else {
    // the thresholds themselves say which teams are asked, so a check that is not named, or named wrongly, asks them as well
    const s = await state(p.id, data.product); const { next, changed, owners } = changeLimits(s.cfg, data.values);
    for (const o of owners) if (!(await hasTeam(user, p.id, o, of))) throw new ForbiddenError(`Only ${L[o] || o} sets these thresholds${of ? ` of ${of}` : ''}`);
    if (!Object.keys(changed).length) return gate(p.id, data.product, user);
    await note(p.id, data.product, user, 'gate.config', { limits: next, ...changed, note: data.note });
    return s.run ? runQuietly({ projectId: p.id, product: data.product }, user) : gate(p.id, data.product, user);   // the checks that read them run again
  }
  await note(p.id, data.product, user, `gate.${data.kind}`, details);
  // a sign-off or a recorded result changes those lines at once
  return runQuietly({ projectId: p.id, product: data.product }, user);
}

/** Refuse a release while a blocking check fails; the message names the teams. The release agent calls this too. */
export async function assertReady(projectId: string, product: string) {
  const s = await state(projectId, product);
  const { list } = await artifactsOf(projectId, product);
  if (!s.run) throw new AppError('GATE_NOT_RUN', 'Run "Ready to go live?" first', 409);
  const stale = list.filter(a => s.run.hashes?.[a.id] !== a.hash);
  if (stale.length) throw new AppError('GATE_STALE', `Changed since the last check: ${stale.map(a => a.name).join(', ')}. Run the checks again`, 409);
  if (movedLimits(s, list)) throw new AppError('GATE_STALE', 'The thresholds are not the ones of the last check. Run the checks again', 409);
  // requests come in, approvals too, and a product can be put beside the old system after the last run: where this check stops a release, it is
  // worked out now for every product that is beside one, whatever the last run says
  const last: SuiteResult[] = s.run.results || [], beside = SUITES.topic.find(su => su.suite === BESIDE)!; let results = last;
  if (s.cfg.blocking?.[BESIDE] ?? beside.blocking) results = [...last.filter(r => r.suite !== BESIDE), ...await Promise.all(list.filter(a => a.type === 'topic' && a.beside).map(async (a): Promise<SuiteResult> => {
    const t0 = Date.now(), lines = await beside.run(a, { cfg: s.cfg } as Ctx); return { key: `${a.id}:${BESIDE}`, artifact: a.id, artifactType: a.type, artifactName: a.name, team: beside.team, suite: BESIDE, blocking: true, lines, ok: lines.every(l => l.ok), ms: Date.now() - t0, at: new Date().toISOString() }; }))];
  const sum = summary(results);
  if (!sum.ready) { const L = await labelsOf(projectId); throw new AppError('GATE_BLOCKED', `Not ready to go live: ${sum.blockingFailed} blocking check${sum.blockingFailed > 1 ? 's' : ''} fail. To fix: ${sum.teams.map(t => L[t] || t).join(', ')}`, 409); }
  return sum;
}

export async function submit(data: { projectId: string; product: string; note?: string }, user: AuthUser) {
  const p = await assertEdit(data.projectId, user, 'products', { action: 'submit', product: data.product });
  const sum = await assertReady(p.id, data.product);
  await note(p.id, data.product, user, 'gate.submitted', { note: data.note, ready: sum.ready, checks: sum.checks, passed: sum.passed });
  return { submitted: true, ...sum };
}

/** Audit: the evidence for a release — every check with its owner, versions, approvals, sign-offs, who ran what. */
export async function evidence(projectIdOrSlug: string, product: string, user: AuthUser) {
  const p = await assertProjectAccess(projectIdOrSlug, user);
  const g = await gate(p.id, product, user);
  const runs = (await latest('gate.run', key(p.id, product), 20)).map(r => ({ at: r.createdAt, by: (r.details as any).by, ready: (r.details as any).ready, rerun: (r.details as any).rerun }));
  const scorecards = [];
  for (const a of g.artifacts.filter(a => a.type === 'scorecard')) scorecards.push({ name: a.name, pin: a.pin, versions: await prisma.ruleVersion.findMany({ where: { ruleId: a.id }, select: { version: true, status: true, message: true, createdAt: true, changeStats: true }, orderBy: { version: 'asc' } }) });
  return { product, project: p.name, generatedAt: new Date().toISOString(), generatedBy: user.email, ready: g.ready, teamsToFix: g.teams, artifacts: g.artifacts, results: g.results, scorecards, signoffs: g.signoffs, loadtest: g.loadtest, drill: g.drill, runs, submitted: g.submitted };
}

export const SUITE_LIST = Object.fromEntries(Object.entries(SUITES).map(([k, v]) => [k, v.map(s => ({ suite: s.suite, team: s.team, blocking: s.blocking }))]));
