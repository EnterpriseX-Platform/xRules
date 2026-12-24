// Evidence pack for a review period: what changed and who approved it, releases and rollbacks, break-glass
// sessions, decision volumes and outcomes per product, model inventory and validation status, monitoring alerts.
// Laid out along the headings supervisors usually ask for in model risk reviews (governance, change control,
// inventory, validation, monitoring). It is evidence assembled from the platform's own records, not an
// attestation of compliance with any regulation.
import ExcelJS from 'exceljs';
import { prisma } from '../config/database.js';
import { LIVE, LIVE_SQL, ofProjects } from './decision-record.js';
import { cleaned } from './retention.js';
import { checksText, moveText } from './move-notes.js';
import { NotFoundError } from '../utils/errors.js';
import type { AuthUser } from '../middleware/auth.js';

type Period = { from: Date; to: Date };
const iso = (d: any) => d ? new Date(d).toISOString() : null;
const day = (d: any) => d ? new Date(d).toISOString().replace('T', ' ').slice(0, 16) : '';
const short = (v: any, n = 160) => { const s = typeof v === 'string' ? v : v == null ? '' : JSON.stringify(v); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

const RELEASE_ACTIONS = ['release.create', 'release.revoke', 'release.restore', 'release.rollback', 'release.promote', 'environment.pin', 'rollback.request',
  'unit.release.create', 'unit.release.approve', 'unit.activate.request', 'unit.activate.scheduled', 'unit.activate.held', 'unit.activate.failed', 'unit.activate.replaced', 'unit.activate.cancelled', 'unit.activate', 'unit.canary.start', 'unit.canary-complete', 'unit.rollback.request', 'unit.rollback', 'unit.auto-rollback', 'unit.auto-rollback.failed', 'unit.import.apply',
  'emergency.fix', 'emergency.revert', 'experiment.request.promote'];
const LABEL: Record<string, string> = {
  'release.create': 'Release created', 'release.revoke': 'Release revoked', 'release.restore': 'Revoke undone', 'release.rollback': 'Rolled back', 'release.promote': 'Release promoted',
  'environment.pin': 'Release set in environment', 'rollback.request': 'Rollback requested', 'unit.release.create': 'Unit release created', 'unit.release.approve': 'Unit release approved',
  'unit.activate.request': 'Asked to put live', 'unit.activate': 'Unit put live', 'unit.canary-complete': 'Partial rollout completed', 'unit.rollback': 'Unit rolled back', 'unit.auto-rollback': 'Unit rolled back by its checks', 'unit.activate.scheduled': 'Scheduled to go live', 'unit.activate.held': 'Planned go-live waits for the end of the freeze', 'unit.activate.failed': 'Did not go live as scheduled', 'unit.activate.replaced': 'Planned go-live replaced', 'unit.activate.cancelled': 'Planned go-live cancelled', 'unit.auto-rollback.failed': 'Could not be rolled back by its checks', 'unit.canary.start': 'Partial rollout started', 'unit.rollback.request': 'Unit rollback requested',
  'unit.import.apply': 'Unit imported', 'emergency.fix': 'Emergency fix', 'emergency.revert': 'Emergency revert', 'experiment.request.promote': 'Challenger promotion requested',
  'fixsession.request': 'Fix session requested', 'fixsession.confirm': 'Fix session confirmed', 'fixsession.start': 'Fix session started', 'fixsession.end': 'Fix session ended',
  'fixsession.expired': 'Fix session expired', 'fixsession.summary': 'Fix session summary',
};
const label = (a: string) => LABEL[a] || a.replace(/[._]+/g, ' ').replace(/^./, c => c.toUpperCase());

/** What a kept value is about, in words: names of the things in a list, never the stored text itself. */
export function named(v: any): string {
  if (v == null || typeof v !== 'object') return short(v, 60);
  if (Array.isArray(v)) { const l = v.map(named).filter(Boolean); return l.length > 3 ? `${l.slice(0, 3).join(', ')} and ${l.length - 3} more` : l.join(', '); }
  const name = v.name || v.topic || v.title || v.code || v.id; const did = v.change || v.action;
  if (name && typeof name !== 'object') return `${name}${did && typeof did !== 'object' ? ` ${did}` : ''}`;
  return Object.entries(v).filter(([, x]) => x !== null && typeof x !== 'object').slice(0, 3).map(([k, x]) => `${k} ${x}`).join(', ');
}
export function evidenceText(e: any): string {
  if (!e || typeof e !== 'object') return '';
  const parts: string[] = [];
  const t = e.tests || e.testRun || e.test;
  if (t) parts.push(`Tests ${t.passed ?? '?'}/${t.total ?? t.totalRows ?? '?'} passed${t.id || t.runId ? ` (run ${t.id || t.runId})` : ''}`);
  const s = e.simulation || e.simulations || e.sim;
  if (s) (Array.isArray(s) ? s : [s]).forEach((x: any) => parts.push(`Simulation ${x.id || x.name || ''} ${x.changed != null ? `${x.changed} changed of ${x.total ?? '?'}` : ''}`.trim()));
  const checked = checksText({ ...e.checks, tests: undefined }); if (checked) parts.push(checked);
  if (e.counted) parts.push(`Approved on ${e.counted.passed}/${e.counted.total} test cases passed`);
  for (const k of Object.keys(e)) if (!(k === 'checks' && e.checks?.gate) && !['submission', 'counted', 'tests', 'testRun', 'test', 'simulation', 'simulations', 'sim'].includes(k)) { const said = named(e[k]); if (said) parts.push(`${k[0].toUpperCase()}${k.slice(1).replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()}: ${said}`); }
  return parts.join(' · ');
}

/** Said in a report whose period starts before the day up to which the decisions of the project were removed (retention.ts). */
async function removedNotice(projectId: string, from: Date, effect: (before: Date) => string): Promise<string | null> {
  const before = await cleaned(projectId);
  return before && from < before ? `Decisions made before ${before.toISOString().slice(0, 10)} have been removed: this organization keeps them for a limited number of days. ${effect(before)}` : null;
}

export async function collect(projectId: string, { from, to }: Period) {
  const p = await prisma.project.findUnique({ where: { id: projectId }, include: { workspace: { select: { id: true, name: true, slug: true, settings: true } } } });
  if (!p) throw new NotFoundError('Project');
  const range = { gte: from, lte: to };

  // 1. changes: every approval request raised or decided in the period
  const reviews = await prisma.reviewRequest.findMany({ where: { projectId, OR: [{ createdAt: range }, { decidedAt: range }] }, orderBy: { createdAt: 'asc' } });
  const changes = reviews.map(r => ({ id: r.id, raised: iso(r.createdAt), item: r.title, kind: r.targetType, requester: r.submittedBy, reason: r.note || '', status: r.status,
    approver: r.reviewedBy || '', decisionNote: r.decisionNote || '', decided: iso(r.decidedAt), evidence: evidenceText(r.evidence), selfApproved: !!r.reviewedBy && r.reviewedBy === r.submittedBy }));

  // 2. releases and rollbacks
  const releases = await prisma.release.findMany({ where: { projectId, OR: [{ createdAt: range }, { updatedAt: range }] }, include: { createdBy: { select: { email: true } }, pinnedIn: { select: { name: true } } }, orderBy: { createdAt: 'asc' } });
  const logs = await prisma.auditLog.findMany({ where: { workspaceId: p.workspaceId, createdAt: range, OR: [{ details: { path: ['projectId'], equals: projectId } }, { resourceId: projectId }, { resource: 'fix_session' }] },
    include: { user: { select: { email: true } } }, orderBy: { createdAt: 'asc' } });
  const releaseEvents = logs.filter(l => RELEASE_ACTIONS.includes(l.action)).map(l => ({ at: iso(l.createdAt), what: label(l.action), by: l.user?.email || '', item: l.resourceId || '',
    detail: short(moveText(Object.fromEntries(Object.entries((l.details as any) || {}).filter(([k]) => !['projectId', 'teams', 'highlight'].includes(k))), o => short(o, 200)), 400), rollback: /rollback|revert|revoke/.test(l.action) }));

  // 3. break-glass sessions overlapping the period
  const bg = ((p.workspace.settings as any)?.breakglass?.sessions || []) as any[];
  const sessions = bg.filter(s => { const a = new Date(s.startedAt || s.requestedAt).getTime(); const b = new Date(s.endedAt || s.expiresAt || Date.now()).getTime(); return a <= to.getTime() && b >= from.getTime(); })
    .map(s => ({ id: s.id, who: s.email, reason: s.reason, ticket: s.ticket || '', requested: s.requestedAt, started: s.startedAt || '', ended: s.endedAt || s.expiresAt || '', confirmedBy: s.confirmedBy || '', status: s.status,
      actions: logs.filter(l => (l.details as any)?.fixSession === s.id && !l.action.startsWith('fixsession.')).length }));
  const sessionEvents = logs.filter(l => l.action.startsWith('fixsession.') || (l.details as any)?.fixSession).map(l => ({ at: iso(l.createdAt), what: label(l.action), by: l.user?.email || '', session: (l.details as any)?.fixSession || '' }));

  // 4. decisions per product and outcome (live traffic: tests and challenger shadow runs are left out)
  const volumes = await prisma.$queryRawUnsafe<any[]>(`
    SELECT COALESCE(t.product, t.name, fl.name, r.name, 'Other') AS product,
      COALESCE(e.output->>'outcome', e.output->'decision'->>'outcome', e.output->'body'->>'outcome', e.output->'decision'->>'action', e.output->>'action', CASE WHEN e.status = 'FAILED' THEN 'Error' ELSE 'Answered' END) AS outcome,
      count(*)::int AS n, round(avg(e.duration))::int AS avg_ms, bool_and(t.id IS NULL) AS no_topic
    FROM executions e LEFT JOIN flows fl ON fl.id = e."flowId" LEFT JOIN rules r ON r.id = e."ruleId"
      LEFT JOIN topics t ON t.id = COALESCE(fl."topicId", e.lineage->>'topicId')
    WHERE COALESCE(fl."projectId", r."projectId", e."projectId") = $1 AND e."createdAt" BETWEEN ($2::timestamptz AT TIME ZONE 'UTC') AND ($3::timestamptz AT TIME ZONE 'UTC')
      AND e."targetType" IS DISTINCT FROM 'challenger' AND ${LIVE_SQL}
    GROUP BY 1, 2 ORDER BY 1, 3 DESC`, projectId, from, to);
  // the hourly decision rollups (Monitor) count every product decision, API or not; use them when there are any
  const roll = await prisma.decisionRollup.findMany({ where: { projectId, hour: { gte: new Date(from.getTime() - 3600_000 + 1), lte: to } } }).catch(() => [] as any[]);
  if (roll.length) {
    const topics = new Map((await prisma.topic.findMany({ where: { id: { in: [...new Set(roll.map(r => r.topicId))] } }, select: { id: true, name: true, product: true } })).map(t => [t.id, t.product || t.name]));
    const agg = new Map<string, number>();
    for (const r of roll) for (const [o, n] of Object.entries((r.outcomes as any) || {})) { const k = `${topics.get(r.topicId) || 'Other'}\u0000${o}`; agg.set(k, (agg.get(k) || 0) + Number(n)); }
    const keep = volumes.filter(v => v.no_topic); volumes.length = 0; volumes.push(...keep);
    for (const [k, n] of agg) { const [product, outcome] = k.split('\u0000'); volumes.push({ product, outcome, n, avg_ms: 0 }); }
    volumes.sort((a, b) => a.product.localeCompare(b.product) || b.n - a.n);
  }
  const products = new Map<string, { product: string; total: number; outcomes: { outcome: string; n: number }[]; avgMs: number }>();
  for (const v of volumes) {
    const x = products.get(v.product) || { product: v.product, total: 0, outcomes: [] as { outcome: string; n: number }[], avgMs: 0 };
    x.avgMs = Math.round((x.avgMs * x.total + v.avg_ms * v.n) / (x.total + v.n)); x.total += v.n; x.outcomes.push({ outcome: String(v.outcome), n: v.n }); products.set(v.product, x);
  }

  // which program made them, and from when to when: an older record does not name it
  const ran = await prisma.execution.groupBy({ by: ['programVersion'], where: { ...ofProjects([projectId]), ...LIVE, createdAt: range }, _count: { _all: true }, _min: { createdAt: true }, _max: { createdAt: true } });
  const programs = ran.map(r => ({ version: r.programVersion ?? 'Not recorded', decisions: r._count._all, first: iso(r._min.createdAt), last: iso(r._max.createdAt) })).sort((a, b) => String(a.first).localeCompare(String(b.first)));

  // 5. model inventory: trained / PMML / LLM models and scorecards
  const models = await prisma.model.findMany({ where: { projectId }, include: { versions: { select: { version: true, status: true, report: true, trainedAt: true, publishedAt: true, createdById: true }, orderBy: { version: 'desc' } } }, orderBy: { name: 'asc' } });
  const cards = (await prisma.rule.findMany({ where: { projectId, library: true } as any, orderBy: { name: 'asc' } })).filter((r: any) => r.outputSchema?.['x-contract']);
  const inventory: any[] = [];
  for (const m of models) {
    const live = m.versions.find(v => v.status === 'PUBLISHED');
    inventory.push({ kind: 'model', id: m.id, slug: m.slug, name: m.name, type: m.type, owner: (m.metadata as any)?.ownerTeam || '', status: m.status, versions: m.versions.length,
      liveVersion: live?.version ?? null, validation: live ? 'Published (validated)' : m.versions.some(v => v.status === 'READY') ? 'Trained, awaiting validation' : 'Not validated', metrics: metricsOf(live?.report) });
  }
  for (const c of cards) {
    const k = (c as any).outputSchema['x-contract'];
    const vs = await prisma.ruleVersion.findMany({ where: { ruleId: c.id }, orderBy: { version: 'desc' } });
    const ok = vs.find(v => (v.status as any) === 'PUBLISHED'); const st = (ok as any)?.changeStats || {};
    inventory.push({ kind: 'scorecard', id: c.id, slug: k.code || c.slug, name: c.name, type: 'Scorecard', owner: k.ownerTeam || '', status: ok ? 'ACTIVE' : 'INACTIVE', versions: vs.length,
      liveVersion: ok?.version ?? null, validation: ok ? `Approved by ${st.approvedBy || k.approverTeam || 'Model Validation'}${st.approvedAt ? ' on ' + String(st.approvedAt).slice(0, 10) : ''}` : 'Awaiting Model Validation', metrics: '' });
  }

  // 6. monitoring alerts raised in the period
  const alerts = (await prisma.alertEvent.findMany({ where: { startedAt: range, rule: { projectId } }, include: { rule: true }, orderBy: { startedAt: 'asc' } }))
    .map(a => ({ at: iso(a.startedAt), alert: a.rule.name, metric: a.rule.metric, value: a.value, threshold: a.rule.threshold, message: a.message, status: a.status, resolved: iso(a.resolvedAt), acknowledgedBy: a.ackBy || '' }));

  // what is said about the counts goes by what was counted above, not by what Monitor could have counted
  const removed = await removedNotice(projectId, from, before => (roll.some(r => r.hour < before) ? 'For that time the counts are incomplete: only products of this project are in them, for the hours that Monitor counted.' : 'The counts for that time are incomplete.'));
  const decisionsTotal = [...products.values()].reduce((a, x) => a + x.total, 0);
  return {
    title: 'Evidence pack', project: { id: p.id, name: p.name, slug: p.slug }, tenant: p.workspace.name,
    period: { from: from.toISOString(), to: to.toISOString() }, generatedAt: new Date().toISOString(),
    note: 'Assembled from xRules records for review. Headings follow common model risk review areas (governance, change control, inventory, validation, monitoring). It is evidence, not a statement of compliance.' + (removed ? ` ${removed}` : ''),
    summary: { changes: changes.length, approved: changes.filter(c => c.status === 'APPROVED').length, rejected: changes.filter(c => c.status === 'REJECTED').length, pending: changes.filter(c => c.status === 'PENDING').length,
      releases: releases.length, rollbacks: releaseEvents.filter(e => e.rollback).length, breakGlass: sessions.length, decisions: decisionsTotal, products: products.size,
      models: inventory.length, validated: inventory.filter(i => i.liveVersion != null).length, alerts: alerts.length },
    changes,
    releases: releases.map(r => ({ name: r.name, status: r.status, by: r.createdBy?.email || '', created: iso(r.createdAt), environments: r.pinnedIn.map(e => e.name).join(', '), description: r.description || '' })),
    releaseEvents, breakGlass: sessions, breakGlassEvents: sessionEvents,
    decisions: [...products.values()].sort((a, b) => b.total - a.total),
    programs, inventory, alerts,
  };
}
export type Pack = Awaited<ReturnType<typeof collect>>;

function metricsOf(rep: any): string {
  const m = rep?.metrics || {};
  const pref = ['auc', 'roc_auc', 'gini', 'ks', 'accuracy', 'f1', 'f1_macro', 'precision', 'recall', 'rmse', 'mae', 'r2'];
  const keys = [...pref.filter(k => typeof m[k] === 'number'), ...Object.keys(m).filter(k => !pref.includes(k) && typeof m[k] === 'number')].slice(0, 5);
  return keys.map(k => `${k.toUpperCase()} ${Number(m[k]).toFixed(3)}`).join(' · ');
}

/** Population stability between two samples of a numeric output, over the first sample's deciles. */
export function psi(a: number[], b: number[]) {
  if (a.length < 20 || b.length < 20) return null;
  const s = [...a].sort((x, y) => x - y);
  const cuts = Array.from({ length: 9 }, (_, i) => s[Math.floor(((i + 1) / 10) * s.length)]);
  const bin = (v: number) => { let i = 0; while (i < cuts.length && v > cuts[i]) i++; return i; };
  const dist = (xs: number[]) => { const c = new Array(10).fill(0); xs.forEach(v => c[bin(v)]++); return c.map(n => Math.max(n / xs.length, 1e-4)); };
  const pa = dist(a), pb = dist(b);
  return Number(pa.reduce((acc, x, i) => acc + (pb[i] - x) * Math.log(pb[i] / x), 0).toFixed(4));
}

// ---------------------------------------------------------------- per model / scorecard validation report
export async function validationReport(projectId: string, kind: string, id: string, { from, to }: Period) {
  const mid = new Date((from.getTime() + to.getTime()) / 2);
  const p = await prisma.project.findUnique({ where: { id: projectId }, select: { name: true, workspaceId: true } });
  const logs = await prisma.auditLog.findMany({ where: { workspaceId: p!.workspaceId, createdAt: { gte: from, lte: to }, OR: [{ resourceId: id }, { details: { path: ['scorecardId'], equals: id } }] }, include: { user: { select: { email: true } } }, orderBy: { createdAt: 'asc' } });
  if (kind === 'model') {
    const m = await prisma.model.findFirst({ where: { id, projectId }, include: { versions: { orderBy: { version: 'desc' } } } });
    if (!m) throw new NotFoundError('Model');
    const live = m.versions.find(v => v.status === 'PUBLISHED');
    const rep: any = live?.report || {};
    return { kind, id, slug: m.slug, name: m.name, type: m.type, project: p!.name, period: { from: iso(from), to: iso(to) }, generatedAt: iso(new Date()),
      performance: { version: live?.version ?? null, metrics: rep.metrics || {}, text: metricsOf(rep) || 'No evaluation metrics recorded', confusion: rep.confusion ?? null, importance: rep.importance ?? null },
      stability: { psi: rep.psi ?? null, text: rep.psi != null ? `PSI ${rep.psi}` : 'No scored population recorded for this model in the period' },
      overrides: { emergencyChanges: logs.filter(l => l.action.startsWith('emergency.')).length, text: 'Emergency changes to this model in the period' },
      signOff: m.versions.map(v => ({ version: v.version, status: v.status, trained: iso(v.trainedAt), published: iso(v.publishedAt), by: v.createdById || '' })),
      history: logs.map(l => ({ at: iso(l.createdAt), what: label(l.action), by: l.user?.email || '' })) };
  }
  const c: any = await prisma.rule.findFirst({ where: { id, projectId } });
  const k = c?.outputSchema?.['x-contract'];
  if (!c || !k) throw new NotFoundError('Scorecard');
  const vs = await prisma.ruleVersion.findMany({ where: { ruleId: c.id }, orderBy: { version: 'desc' } });
  const scoreKey = k.outputs?.score || 'score'; const bandKey = k.outputs?.band;
  const rows = await prisma.execution.findMany({ where: { ruleId: c.id, createdAt: { gte: from, lte: to }, status: 'SUCCESS' }, select: { output: true, createdAt: true, ruleVersion: true }, take: 50000, orderBy: { createdAt: 'asc' } });
  const removed = await removedNotice(projectId, from, () => 'The figures cover only what is left of the period.');
  const num = (o: any) => { const v = Number((o as any)?.[scoreKey]); return isFinite(v) ? v : null; };
  const first = rows.filter(r => r.createdAt < mid).map(r => num(r.output)).filter((x): x is number => x != null);
  const second = rows.filter(r => r.createdAt >= mid).map(r => num(r.output)).filter((x): x is number => x != null);
  const all = [...first, ...second];
  const bands: Record<string, number> = {};
  if (bandKey) rows.forEach(r => { const b = String((r.output as any)?.[bandKey] ?? '—'); bands[b] = (bands[b] || 0) + 1; });
  const ps = psi(first, second);
  // pinned versions behind the approved one are deliberate exceptions to the latest validated scorecard
  const approved = vs.find(v => (v.status as any) === 'PUBLISHED');
  const behind = rows.filter(r => approved && r.ruleVersion != null && r.ruleVersion < approved.version).length;
  return { kind: 'scorecard', id, slug: k.code || c.slug, name: c.name, type: 'Scorecard', project: p!.name, period: { from: iso(from), to: iso(to) }, generatedAt: iso(new Date()), notice: removed,
    owner: k.ownerTeam, approver: k.approverTeam,
    performance: { scored: all.length, mean: all.length ? Number((all.reduce((a, b) => a + b, 0) / all.length).toFixed(2)) : null, min: all.length ? Math.min(...all) : null, max: all.length ? Math.max(...all) : null, bands,
      text: all.length ? `${all.length} scored · mean ${(all.reduce((a, b) => a + b, 0) / all.length).toFixed(1)}` : 'No scores recorded in the period' },
    stability: { psi: ps, firstHalf: first.length, secondHalf: second.length, text: ps == null ? 'Not enough scores in the period to compare halves' : `PSI ${ps} between the first and second half of the period (${ps < 0.1 ? 'stable' : ps < 0.25 ? 'some shift' : 'significant shift'})` },
    overrides: { olderVersionRuns: behind, emergencyChanges: logs.filter(l => l.action.startsWith('emergency.')).length, text: `${behind} runs on a version older than the approved one · ${logs.filter(l => l.action.startsWith('emergency.')).length} emergency changes` },
    signOff: vs.map(v => { const s: any = (v as any).changeStats || {}; return { version: v.version, status: String(v.status), approvedBy: s.approvedBy || '', approvedAt: s.approvedAt || '', note: s.note || '', created: iso(v.createdAt) }; }),
    history: logs.map(l => ({ at: iso(l.createdAt), what: label(l.action), by: l.user?.email || '' })) };
}
export type Validation = Awaited<ReturnType<typeof validationReport>>;

export async function noteExport(projectId: string, user: AuthUser, format: string, pack: Pack) {
  const gov = await import('../services/governance.service.js');
  await gov.audit(projectId, user, 'evidence.export', 'project', projectId, { format, from: pack.period.from, to: pack.period.to });
}

// ---------------------------------------------------------------- XLSX
const SHEETS = (pack: Pack): [string, string[], any[][]][] => [
  ['Changes', ['Raised', 'Item', 'Kind', 'Requester', 'Reason', 'Status', 'Approver', 'Decision note', 'Decided', 'Linked tests and simulations'],
    pack.changes.map(c => [day(c.raised), c.item, c.kind, c.requester, c.reason, c.status, c.approver, c.decisionNote, day(c.decided), c.evidence])],
  ['Releases', ['Created', 'Release', 'Status', 'By', 'Environments', 'Description'], pack.releases.map(r => [day(r.created), r.name, r.status, r.by, r.environments, r.description])],
  ['Release events', ['When', 'What', 'By', 'Item', 'Detail'], pack.releaseEvents.map(e => [day(e.at), e.what, e.by, e.item, e.detail])],
  ['Break-glass', ['Requested', 'Who', 'Reason', 'Ticket', 'Started', 'Ended', 'Confirmed by', 'Status', 'Actions in session'],
    pack.breakGlass.map(s => [day(s.requested), s.who, s.reason, s.ticket, day(s.started), day(s.ended), s.confirmedBy, s.status, s.actions])],
  ['Decisions', ['Product', 'Outcome', 'Decisions', 'Share', 'Average ms'], pack.decisions.flatMap(d => d.outcomes.map(o => [d.product, o.outcome, o.n, d.total ? Number((o.n / d.total).toFixed(4)) : 0, d.avgMs]))],
  ['Program versions', ['Version', 'Decisions', 'First', 'Last'], (pack.programs || []).map(v => [v.version, v.decisions, day(v.first), day(v.last)])],
  ['Model inventory', ['Kind', 'Name', 'Code', 'Type', 'Owner', 'Status', 'Versions', 'Live version', 'Validation', 'Metrics'],
    pack.inventory.map(i => [i.kind, i.name, i.slug, i.type, i.owner, i.status, i.versions, i.liveVersion ?? '', i.validation, i.metrics])],
  ['Alerts', ['Raised', 'Alert', 'Metric', 'Value', 'Threshold', 'Message', 'Status', 'Resolved', 'Acknowledged by'],
    pack.alerts.map(a => [day(a.at), a.alert, a.metric, a.value, a.threshold, a.message, a.status, day(a.resolved), a.acknowledgedBy])],
];

function sheet(wb: ExcelJS.Workbook, name: string, head: string[], rows: any[][]) {
  const ws = wb.addWorksheet(name);
  ws.addRow(head).font = { bold: true };
  ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE0E0E0' } };
  rows.forEach(r => ws.addRow(r));
  ws.columns.forEach((c, i) => { c.width = Math.min(60, Math.max(10, head[i].length + 2, ...rows.map(r => String(r[i] ?? '').length + 2))); });
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  if (!rows.length) ws.addRow(['None in this period']);
}

export async function toXlsx(pack: Pack) {
  const wb = new ExcelJS.Workbook(); wb.creator = 'xRules';
  const s = wb.addWorksheet('Summary');
  [['Evidence pack'], ['Project', pack.project.name], ['Tenant', pack.tenant], ['Period', `${pack.period.from.slice(0, 10)} to ${pack.period.to.slice(0, 10)}`], ['Generated', day(pack.generatedAt)], [],
    ...Object.entries(pack.summary).map(([k, v]) => [k.replace(/([A-Z])/g, ' $1').replace(/^./, c => c.toUpperCase()), v]), [], [pack.note]].forEach(r => s.addRow(r));
  s.getRow(1).font = { bold: true, size: 14 }; s.getColumn(1).width = 22; s.getColumn(2).width = 40;
  for (const [n, h, r] of SHEETS(pack)) sheet(wb, n, h, r);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

export async function validationXlsx(v: Validation) {
  const wb = new ExcelJS.Workbook(); wb.creator = 'xRules';
  const s = wb.addWorksheet('Validation');
  [['Model validation report'], ['Name', v.name], ['Code', v.slug], ['Type', v.type], ['Period', `${v.period.from?.slice(0, 10)} to ${v.period.to?.slice(0, 10)}`], ...((v as any).notice ? [['Note', (v as any).notice]] : []), [],
    ['Performance', v.performance.text], ['Stability', v.stability.text], ['Overrides and exceptions', v.overrides.text]].forEach(r => s.addRow(r));
  s.getRow(1).font = { bold: true, size: 14 }; s.getColumn(1).width = 26; s.getColumn(2).width = 80;
  sheet(wb, 'Sign-off', Object.keys(v.signOff[0] || { version: 0 }), v.signOff.map((x: any) => Object.values(x)));
  sheet(wb, 'History', ['When', 'What', 'By'], v.history.map(h => [day(h.at), h.what, h.by]));
  return Buffer.from(await wb.xlsx.writeBuffer());
}

// ---------------------------------------------------------------- PDF (A4 landscape, built-in Helvetica; no extra libraries)
class Pdf {
  private pages: string[] = []; private cur: string[] = []; y = 0;
  readonly W = 842; readonly H = 595; readonly M = 40;
  constructor(private footer: string) { this.page(); }
  private esc(s: string) { return s.replace(/[^\x20-\x7e]/g, c => c === '…' ? '...' : c === '·' ? '-' : c === '—' || c === '–' ? '-' : '?').replace(/([\\()])/g, '\\$1'); }
  page() { if (this.cur.length) this.pages.push(this.cur.join('\n')); this.cur = []; this.y = this.H - this.M; }
  need(h: number) { if (this.y - h < this.M + 20) this.page(); }
  text(x: number, s: string, size = 9, bold = false, grey = false) { this.cur.push(`BT ${grey ? '0.32 0.32 0.32 rg' : '0.09 0.09 0.09 rg'} /${bold ? 'F2' : 'F1'} ${size} Tf ${x.toFixed(1)} ${this.y.toFixed(1)} Td (${this.esc(s)}) Tj ET`); }
  rect(x: number, y: number, w: number, h: number, grey: number) { this.cur.push(`${grey} ${grey} ${grey} rg ${x} ${y} ${w} ${h} re f`); }
  line(x1: number, y1: number, x2: number, y2: number) { this.cur.push(`0.88 0.88 0.88 RG 0.5 w ${x1} ${y1} m ${x2} ${y2} l S`); }
  fit(s: string, w: number, size: number) { const max = Math.max(3, Math.floor(w / (size * 0.5))); return s.length > max ? s.slice(0, max - 3) + '...' : s; }
  wrap(s: string, w: number, size: number) { const max = Math.max(10, Math.floor(w / (size * 0.5))); const out: string[] = []; let line = '';
    for (const word of String(s).split(/\s+/)) { if ((line + ' ' + word).trim().length > max) { if (line) out.push(line); line = word; } else line = (line + ' ' + word).trim(); } if (line) out.push(line); return out; }
  h1(s: string) { this.need(40); this.text(this.M, s, 20, true); this.y -= 28; }
  h2(s: string) { this.need(60); this.y -= 8; this.text(this.M, s, 13, true); this.y -= 6; this.line(this.M, this.y, this.W - this.M, this.y); this.y -= 14; }
  para(s: string, size = 9, grey = true) { for (const l of this.wrap(s, this.W - 2 * this.M, size)) { this.need(14); this.text(this.M, l, size, false, grey); this.y -= size + 4; } }
  kv(rows: [string, any][]) { for (const [k, v] of rows) { this.need(14); this.text(this.M, k, 9, false, true); this.text(this.M + 170, this.fit(String(v ?? ''), this.W - 2 * this.M - 170, 9), 9); this.y -= 13; } }
  table(head: string[], rows: any[][], widths: number[]) {
    const total = widths.reduce((a, b) => a + b, 0); const ws = widths.map(w => (w / total) * (this.W - 2 * this.M));
    const header = () => { this.need(36); this.rect(this.M, this.y - 5, this.W - 2 * this.M, 16, 0.88); let x = this.M + 4; head.forEach((h, i) => { this.text(x, this.fit(h, ws[i] - 6, 8), 8, true); x += ws[i]; }); this.y -= 16; };
    header();
    if (!rows.length) { this.text(this.M + 4, 'None in this period', 8, false, true); this.y -= 14; return; }
    for (const r of rows) {
      if (this.y - 14 < this.M + 20) { this.page(); header(); }
      let x = this.M + 4; r.forEach((c, i) => { this.text(x, this.fit(String(c ?? ''), ws[i] - 6, 8), 8); x += ws[i]; });
      this.y -= 4; this.line(this.M, this.y, this.W - this.M, this.y); this.y -= 10;
    }
    this.y -= 6;
  }
  build(): Buffer {
    this.page();
    const objs: string[] = [];
    const n = this.pages.length;
    // 1 catalog, 2 pages, 3 F1, 4 F2, then per page: page, content
    objs[1] = `<< /Type /Catalog /Pages 2 0 R >>`;
    objs[2] = `<< /Type /Pages /Kids [${this.pages.map((_, i) => `${5 + i * 2} 0 R`).join(' ')}] /Count ${n} >>`;
    objs[3] = `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>`;
    objs[4] = `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>`;
    this.pages.forEach((body, i) => {
      const foot = `BT 0.32 0.32 0.32 rg /F1 7 Tf ${this.M} 22 Td (${this.esc(this.footer)}) Tj ET BT /F1 7 Tf ${this.W - this.M - 50} 22 Td (Page ${i + 1} of ${n}) Tj ET`;
      const content = body + '\n' + foot;
      objs[5 + i * 2] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${this.W} ${this.H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${6 + i * 2} 0 R >>`;
      objs[6 + i * 2] = `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`;
    });
    let out = '%PDF-1.4\n'; const offs: number[] = [];
    for (let i = 1; i < objs.length; i++) { offs[i] = Buffer.byteLength(out, 'latin1'); out += `${i} 0 obj\n${objs[i]}\nendobj\n`; }
    const xref = Buffer.byteLength(out, 'latin1');
    out += `xref\n0 ${objs.length}\n0000000000 65535 f \n` + offs.slice(1).map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
    out += `trailer\n<< /Size ${objs.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return Buffer.from(out, 'latin1');
  }
}

export function toPdf(pack: Pack) {
  const d = new Pdf(`xRules evidence pack - ${pack.project.name} - ${pack.period.from.slice(0, 10)} to ${pack.period.to.slice(0, 10)} - generated ${day(pack.generatedAt)} UTC`);
  d.h1('Evidence pack');
  d.kv([['Project', pack.project.name], ['Tenant', pack.tenant], ['Review period', `${pack.period.from.slice(0, 10)} to ${pack.period.to.slice(0, 10)}`], ['Generated', `${day(pack.generatedAt)} UTC`]]);
  d.y -= 4; d.para(pack.note);
  d.h2('1. Summary');
  const s = pack.summary;
  d.kv([['Changes requested', `${s.changes} (approved ${s.approved}, rejected ${s.rejected}, pending ${s.pending})`], ['Releases', s.releases], ['Rollbacks and reverts', s.rollbacks],
    ['Break-glass sessions', s.breakGlass], ['Decisions', `${s.decisions} across ${s.products} products`], ['Models and scorecards', `${s.models} (${s.validated} with a validated live version)`], ['Monitoring alerts', s.alerts]]);
  d.h2('2. Change control: every change with requester, approver, reason and linked evidence');
  d.table(['Raised', 'Item', 'Kind', 'Requester', 'Reason', 'Status', 'Approver', 'Decided', 'Tests and simulations'],
    pack.changes.map(c => [day(c.raised), c.item, c.kind, c.requester, c.reason, c.status, c.approver, day(c.decided), c.evidence]), [9, 14, 8, 13, 14, 7, 13, 9, 18]);
  d.h2('3. Releases and rollbacks');
  d.table(['Created', 'Release', 'Status', 'By', 'Environments'], pack.releases.map(r => [day(r.created), r.name, r.status, r.by, r.environments]), [10, 30, 8, 18, 20]);
  d.table(['When', 'What', 'By', 'Detail'], pack.releaseEvents.map(e => [day(e.at), e.what, e.by, e.detail]), [10, 16, 16, 50]);
  d.h2('4. Break-glass (emergency access) sessions');
  d.table(['Requested', 'Who', 'Reason', 'Ticket', 'Started', 'Ended', 'Confirmed by', 'Status', 'Actions'],
    pack.breakGlass.map(x => [day(x.requested), x.who, x.reason, x.ticket, day(x.started), day(x.ended), x.confirmedBy, x.status, x.actions]), [10, 14, 20, 8, 10, 10, 14, 7, 5]);
  d.h2('5. Decision volumes and outcomes per product');
  d.table(['Product', 'Outcome', 'Decisions', 'Share', 'Average ms'], pack.decisions.flatMap(p => p.outcomes.map(o => [p.product, o.outcome, o.n, p.total ? `${((o.n / p.total) * 100).toFixed(1)}%` : '', p.avgMs])), [30, 24, 10, 10, 10]);
  if (pack.programs?.length) d.table(['Program version', 'Decisions', 'First', 'Last'], pack.programs.map(v => [v.version, v.decisions, day(v.first), day(v.last)]), [30, 10, 14, 14]);
  d.h2('6. Model inventory and validation status');
  d.table(['Kind', 'Name', 'Code', 'Owner', 'Status', 'Live version', 'Validation', 'Metrics'],
    pack.inventory.map(i => [i.kind, i.name, i.slug, i.owner, i.status, i.liveVersion ?? '-', i.validation, i.metrics]), [8, 18, 14, 12, 8, 7, 22, 16]);
  d.h2('7. Monitoring alerts');
  d.table(['Raised', 'Alert', 'Value', 'Threshold', 'Status', 'Resolved', 'Message'], pack.alerts.map(a => [day(a.at), a.alert, a.value, a.threshold, a.status, day(a.resolved), a.message]), [10, 22, 7, 7, 8, 10, 30]);
  return d.build();
}

export function validationPdf(v: Validation) {
  const d = new Pdf(`xRules model validation report - ${v.name} - ${v.period.from?.slice(0, 10)} to ${v.period.to?.slice(0, 10)}`);
  d.h1('Model validation report');
  d.kv([['Model or scorecard', `${v.name} (${v.slug})`], ['Type', v.type], ['Project', v.project], ['Review period', `${v.period.from?.slice(0, 10)} to ${v.period.to?.slice(0, 10)}`],
    ...((v as any).owner ? [['Owner team', (v as any).owner], ['Approver team', (v as any).approver]] as [string, any][] : [])]);
  if ((v as any).notice) { d.y -= 4; d.para((v as any).notice); }
  d.h2('1. Performance'); d.para(v.performance.text, 10, false);
  const bands = (v.performance as any).bands; if (bands && Object.keys(bands).length) d.table(['Band', 'Count'], Object.entries(bands).map(([b, n]) => [b, n]), [30, 10]);
  d.h2('2. Stability'); d.para(v.stability.text, 10, false);
  d.h2('3. Overrides and exceptions'); d.para(v.overrides.text, 10, false);
  d.h2('4. Sign-off');
  const so = v.signOff as any[];
  d.table(Object.keys(so[0] || { version: '' }).map(k => k.replace(/([A-Z])/g, ' $1').replace(/^./, c => c.toUpperCase())), so.map(x => Object.values(x).map(y => String(y ?? '').slice(0, 19).replace('T', ' '))), Object.keys(so[0] || { v: 1 }).map(() => 10));
  d.h2('5. Change history in the period');
  d.table(['When', 'What', 'By'], v.history.map(h => [day(h.at), h.what, h.by]), [12, 30, 20]);
  return d.build();
}
