import { prisma } from '../config/database.js';
import { NotFoundError, ValidationError } from '../utils/errors.js';
import { assertProjectAccess } from './_access.js';
import { assertReach } from '../platform/scope.js';
import { rehearse } from '../platform/reach-out.js';
import { assertViewItem, mayViewIds } from './view.js';
import type { AuthUser } from '../middleware/auth.js';

// Run a rule at a specific historical version (no execution log written — simulation is dry-run)
// version 'draft' (or a version with no snapshot) runs the rule as it is being edited now
type Ver = number | 'draft';
// the person's access is checked once, on the rule (simulated); the run itself carries who it is for
const SERVER = { userId: '__system__', email: 'simulation@xrules' } as AuthUser;
/** The rule a simulation of this project names: of the same organization, and open to the person; else it does not exist. */
async function simulated(ruleId: unknown, projectId: string, user: AuthUser) {
  const rule = await prisma.rule.findUnique({ where: { id: String(ruleId) }, include: { project: { include: { workspace: true } } } });
  if (!rule) throw new NotFoundError('Rule');
  await assertReach(rule.projectId, { projectId, userId: user.userId }, 'Rule');
  return rule;
}
type SimRule = Awaited<ReturnType<typeof simulated>>;
/** left: the steps that write or send, which a simulation names instead of performing them */
async function executeAtVersion(rule: SimRule, version: Ver, input: any, user: AuthUser, left: Set<string>, scope: 'rule' | 'topic' = 'rule'): Promise<{ output: any }> {
  const run = { projectId: rule.projectId, userId: user.userId };
  const rv = version === 'draft' ? null : await prisma.ruleVersion.findUnique({ where: { ruleId_version: { ruleId: rule.id, version: Number(version) } } });
  if (version !== 'draft' && !rv) throw new NotFoundError(`Version ${version}`);
  // the same execution path as the Test tab, with that version's content; inline, so no execution row is written
  const row: any = rv ? { ...rule, definition: rv.definition, ruleVariables: rv.ruleVariables ?? rule.ruleVariables, version: rv.version } : rule;
  // a topic case is the topic's input: run the whole topic with this rule at that version, so the rule gets what earlier steps work out
  if (scope === 'topic' && rule.topicId) {
    const { runTopic } = await import('../platform/topic-run.js');
    const res: any = await rehearse(left, () => runTopic(rule.topicId!, input ?? {}, { overrides: { [rule.id]: row.definition }, run }));
    return { output: res?.output };
  }
  const { executeRule } = await import('./execute.service.js');
  const res: any = await rehearse(left, () => executeRule(rule.id, input ?? {}, {}, SERVER, { rule: row, by: run }));
  return { output: res?.output };
}

// saved test cases (or a custom input) to run instead of a single raw input / recent executions
interface SimCase { name: string; input: any; scope?: 'rule' | 'topic' }
interface DiffConfig { ruleId: string; versionA: Ver; versionB: Ver; input?: any; cases?: SimCase[] }
interface ReplayConfig { ruleId: string; versionA: Ver; versionB: Ver; sampleSize?: number; cases?: SimCase[] }
interface SweepConfig { ruleId: string; version: Ver; baseInput: any; axis: string; values: any[]; scope?: 'rule' | 'topic' }

// run every case on A and B; one row per case, changed when the outputs differ
async function compareCases(rule: SimRule, a: Ver, b: Ver, cases: SimCase[], user: AuthUser) {
  const rows: any[] = []; const left = new Set<string>();
  for (const c of cases.slice(0, 500)) {
    const [ra, rb] = await Promise.all([
      executeAtVersion(rule, a, c.input ?? {}, user, left, c.scope).catch(e => ({ error: String(e?.response?.data?.error?.message || e?.message || e) })),
      executeAtVersion(rule, b, c.input ?? {}, user, left, c.scope).catch(e => ({ error: String(e?.response?.data?.error?.message || e?.message || e) })),
    ]);
    const oa = (ra as any).output, ob = (rb as any).output;
    const keys = Array.from(new Set([...Object.keys(oa && typeof oa === 'object' ? oa : {}), ...Object.keys(ob && typeof ob === 'object' ? ob : {})]));
    const fields = keys.filter(k => JSON.stringify(oa?.[k]) !== JSON.stringify(ob?.[k]));
    rows.push({ name: c.name, input: c.input, a: oa, b: ob, errorA: (ra as any).error, errorB: (rb as any).error,
      changed: JSON.stringify(oa) !== JSON.stringify(ob) || !!(ra as any).error !== !!(rb as any).error, fields });
  }
  return { total: rows.length, changed: rows.filter(r => r.changed).length, versionA: a, versionB: b, cases: rows, notPerformed: [...left] };
}
const validCases = (c: any): SimCase[] | null => Array.isArray(c) && c.length ? c.map((x: any, i: number) => ({ name: String(x?.name || `Case ${i + 1}`), input: x?.input ?? {}, scope: x?.scope === 'topic' ? 'topic' as const : 'rule' as const })) : null;

const fmt = (s: any) => ({
  id: s.id, name: s.name, kind: s.kind.toLowerCase(),
  config: s.config, status: s.status.toLowerCase(),
  result: s.result,
  startedAt: s.startedAt?.toISOString(), finishedAt: s.finishedAt?.toISOString(),
  projectId: s.projectId,
  createdAt: s.createdAt.toISOString(),
});

/** Trying a rule changes nothing, so it is open to everyone who may view the rule (the result shows its versions, a replay its calls); it must be one of that project. */
async function runnable(projectIdOrSlug: string, ruleId: string, user: AuthUser) {
  const p = await assertProjectAccess(projectIdOrSlug, user);
  const rule = await prisma.rule.findUnique({ where: { id: String(ruleId || '') }, select: { projectId: true } });
  if (rule?.projectId !== p.id) throw new NotFoundError('Rule');
  await assertViewItem('rule', String(ruleId), user);
  return p.id;
}

export async function list(projectIdOrSlug: string, user: AuthUser) {
  const project = await assertProjectAccess(projectIdOrSlug, user);
  const rows = await prisma.simulation.findMany({ where: { projectId: project.id }, orderBy: { createdAt: 'desc' }, take: 50 });
  // of a rule, or an optimisation of a product
  const of = (s: any, k: 'ruleId' | 'topicId') => String(s.config?.[k] || '');
  const rule = await mayViewIds('rule', rows.map(s => of(s, 'ruleId')), user), topic = await mayViewIds('topic', rows.map(s => of(s, 'topicId')), user);
  return rows.filter(s => (!of(s, 'ruleId') || rule(of(s, 'ruleId'))) && (!of(s, 'topicId') || topic(of(s, 'topicId')))).map(fmt);
}

export async function get(id: string, user: AuthUser) {
  const s = await prisma.simulation.findUnique({ where: { id } });
  if (!s) throw new NotFoundError('Simulation');
  await assertProjectAccess(s.projectId, user);
  if ((s.config as any)?.ruleId) await assertViewItem('rule', String((s.config as any).ruleId), user);
  if ((s.config as any)?.topicId) await assertViewItem('topic', String((s.config as any).topicId), user);
  return fmt(s);
}

// DIFF: same input, two versions, side-by-side output
export async function runDiff(projectId: string, name: string, config: DiffConfig, user: AuthUser) {
  projectId = await runnable(projectId, config.ruleId, user);
  const rule = await simulated(config?.ruleId, projectId, user);
  const sim = await prisma.simulation.create({
    data: { name, kind: 'DIFF', config: config as any, status: 'RUNNING', startedAt: new Date(), projectId },
  });

  try {
    const cases = validCases(config.cases);
    if (cases) {
      const result = await compareCases(rule, config.versionA, config.versionB, cases, user);
      return fmt(await prisma.simulation.update({ where: { id: sim.id }, data: { status: 'SUCCESS', result, finishedAt: new Date() } }));
    }
    const left = new Set<string>();
    const [outA, outB] = await Promise.all([
      executeAtVersion(rule, config.versionA, config.input, user, left).catch(e => ({ error: e.message })),
      executeAtVersion(rule, config.versionB, config.input, user, left).catch(e => ({ error: e.message })),
    ]);
    const result = {
      input: config.input,
      versionA: { version: config.versionA, ...outA },
      versionB: { version: config.versionB, ...outB },
      diverged: JSON.stringify((outA as any)?.output) !== JSON.stringify((outB as any)?.output),
      notPerformed: [...left],
    };
    return fmt(await prisma.simulation.update({
      where: { id: sim.id },
      data: { status: 'SUCCESS', result, finishedAt: new Date() },
    }));
  } catch (e: any) {
    return fmt(await prisma.simulation.update({
      where: { id: sim.id },
      data: { status: 'FAILED', result: { error: e.message }, finishedAt: new Date() },
    }));
  }
}

// REPLAY: take last N production executions, run new version, compare
export async function runReplay(projectId: string, name: string, config: ReplayConfig, user: AuthUser) {
  projectId = await runnable(projectId, config.ruleId, user);
  const rule = await simulated(config?.ruleId, projectId, user);
  const sim = await prisma.simulation.create({
    data: { name, kind: 'REPLAY', config: config as any, status: 'RUNNING', startedAt: new Date(), projectId },
  });

  const cases = validCases(config.cases);
  if (cases) {
    const result = await compareCases(rule, config.versionA, config.versionB, cases, user);
    return fmt(await prisma.simulation.update({ where: { id: sim.id }, data: { status: 'SUCCESS', result, finishedAt: new Date() } }));
  }
  const sample = config.sampleSize ?? 100;
  const recent = await prisma.execution.findMany({
    where: { ruleId: rule.id, status: 'SUCCESS' },
    orderBy: { createdAt: 'desc' },
    take: sample,
  });

  // recent decisions are real applications: their input shows only to people who may see inputs
  const shown = !recent.length || await (await import('./access.service.js')).inputsVisible(user, { ruleId: config.ruleId });
  let diverged = 0; const left = new Set<string>();
  const samples: any[] = [];
  for (const ex of recent) {
    try {
      const [a, b] = await Promise.all([
        executeAtVersion(rule, config.versionA, ex.input, user, left).catch(() => null),
        executeAtVersion(rule, config.versionB, ex.input, user, left).catch(() => null),
      ]);
      const ao = JSON.stringify((a as any)?.output);
      const bo = JSON.stringify((b as any)?.output);
      if (ao !== bo) {
        diverged++;
        if (samples.length < 10) samples.push({ executionId: ex.id, input: shown ? ex.input : null, ...(!shown && { inputHidden: true }), a: (a as any)?.output, b: (b as any)?.output });
      }
    } catch { /* skip */ }
  }

  const result = {
    total: recent.length, diverged,
    divergeRate: recent.length ? diverged / recent.length : 0,
    samples, notPerformed: [...left],
  };
  return fmt(await prisma.simulation.update({
    where: { id: sim.id },
    data: { status: 'SUCCESS', result, finishedAt: new Date() },
  }));
}

// SWEEP: vary one axis of input, plot output curve
export async function runSweep(projectId: string, name: string, config: SweepConfig, user: AuthUser) {
  projectId = await runnable(projectId, config.ruleId, user);
  const rule = await simulated(config?.ruleId, projectId, user);
  if (String(config.axis).split('.').includes('__proto__')) throw new ValidationError('axis must name an input field');   // it would change every object of the server
  const sim = await prisma.simulation.create({
    data: { name, kind: 'SWEEP', config: config as any, status: 'RUNNING', startedAt: new Date(), projectId },
  });

  const points: any[] = []; const left = new Set<string>(); const axis = String(config.axis).split('.');
  for (const value of config.values) {
    // a dotted axis (InternalRecord.EntityGBI) sets the nested field
    const input = JSON.parse(JSON.stringify(config.baseInput ?? {}));
    let o = input;
    for (const k of axis.slice(0, -1)) o = (o[k] = o[k] && typeof o[k] === 'object' ? o[k] : {});
    o[axis[axis.length - 1]] = value;
    try {
      const out = await executeAtVersion(rule, config.version, input, user, left, config.scope === 'topic' ? 'topic' : 'rule');
      points.push({ value, output: (out as any)?.output });
    } catch (e: any) {
      points.push({ value, error: e.message });
    }
  }

  const result = { axis: config.axis, points, notPerformed: [...left] };
  return fmt(await prisma.simulation.update({
    where: { id: sim.id },
    data: { status: 'SUCCESS', result, finishedAt: new Date() },
  }));
}
