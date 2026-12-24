// Data Layer API used by the Studio:
//   POST /data/connections/:id/test           test + read-only verification (?env=PROD)
//   POST /data/flows/:id/run                  run a Data Flow now
//   POST /data/flows/:id/preview              run on the first 100 rows without writing
//   GET  /data/flows/:id/next-run             next scheduled time
//   POST /data/events                         { projectId, event } → run flows listening for it
//   POST /data/datasets/query                 { projectId, name | datasetId, connectionId, sql, limit?, timeoutSec?, preview? } read-only SQL → snapshot
//   POST /data/datasets/:id/refresh           run the saved query again → new snapshot
//   GET  /data/datasets/:id/snapshots         snapshots (newest first)
//   POST /data/datasets/:id/snapshots/:sid/activate
//   GET  /data/datasets/:id/snapshots/:sid/rows?limit=
//   GET  /data/datasets/:id/lookup?key=a|b    lookup in the active snapshot
//   GET  /data/datasets/:id/used-by           rules and flows that read this Data Set
//   CRUD /data/file-templates
import { Router } from 'express';
import { authMiddleware } from '../middleware/auth.js';
import { prisma } from '../config/database.js';
import { assertEdit, assertProjectAccess } from '../services/_access.js';
import { assertEditAny } from '../services/edit-any.js';
import { assertViewItem, assertViewRun, BY_NAME, mayView, maySeeAny, namesOnly, onlySeen, runsSeen, wantsNames } from '../services/view.js';
import { NotFoundError, ValidationError } from '../utils/errors.js';
import { testConnection } from '../services/connections.service.js';
import { runDataFlow, emitEvent } from '../data/dataflow.service.js';
import * as ds from '../data/datasets-runtime.js';
import { nextRun } from '../data/cron.js';

const r = Router();
const ok = (res: any, data: any, status = 200) => res.status(status).json({ success: true, data });

// A data flow fills data sets: running one for real is for whoever may change the data or the integrations; a preview writes nothing.
async function flowFor(id: string, user: any, perm: 'read' | 'write' = 'write') {
  const f = await prisma.flow.findUnique({ where: { id } });
  if (!f) throw new NotFoundError('Flow');
  await (perm === 'read' ? assertProjectAccess(f.projectId, user).then(() => assertViewItem('flow', f.id, user)) : assertEditAny(f.projectId, user, ['integration', 'data']));
  return f;
}
async function datasetFor(id: string, user: any, perm: 'read' | 'write' = 'read') {
  const d = await prisma.dataset.findUnique({ where: { id } });
  if (!d) throw new NotFoundError('Dataset');
  await (perm === 'read' ? assertProjectAccess(d.projectId, user).then(() => assertViewItem('dataset', d.id, user)) : assertEdit(d.projectId, user, 'data'));
  return d;
}

r.post('/datasets/upload', authMiddleware, async (req, res, next) => {
  try { ok(res, await (await import('../platform/ml.js')).uploadDataset(req.body || {}, req.user!)); } catch (e) { next(e); }
});
r.post('/datasets/query', authMiddleware, async (req, res, next) => {
  try { ok(res, await (await import('../platform/ml.js')).queryDataset(req.body || {}, req.user!)); } catch (e) { next(e); }
});
r.post('/datasets/:id/refresh', authMiddleware, async (req, res, next) => {
  try { ok(res, await (await import('../platform/ml.js')).refreshDataset(req.params.id, req.user!)); } catch (e) { next(e); }
});
r.post('/datasets/:id/profile', authMiddleware, async (req, res, next) => {
  try { ok(res, await (await import('../platform/ml.js')).profileDataset(req.params.id, req.body || {}, req.user!)); } catch (e) { next(e); }
});
r.post('/datasets/:id/prepare', authMiddleware, async (req, res, next) => {
  try { ok(res, await (await import('../platform/ml.js')).prepareDataset(req.params.id, req.body || {}, req.user!)); } catch (e) { next(e); }
});
r.get('/datasets/:id/preparation', authMiddleware, async (req, res, next) => {
  try { ok(res, await (await import('../platform/ml.js')).datasetPreparation(req.params.id, req.user!)); } catch (e) { next(e); }
});
r.post('/connections/:id/test', authMiddleware, async (req, res, next) => {
  try { ok(res, await testConnection(req.params.id, req.user!, (req.query.env as string) || req.body?.env)); } catch (e) { next(e); }
});

r.get('/flows', authMiddleware, async (req, res, next) => {
  try {
    const p = await assertProjectAccess(String(req.query.project_id), req.user!);
    const flows = await onlySeen('flow', await prisma.flow.findMany({ where: { projectId: p.id, kind: 'DATA' }, orderBy: { name: 'asc' } }), req.user!);
    const out = await Promise.all(flows.map(async f => {
      const g: any = f.graph || {}; const ns: any[] = g.nodes || [];
      const src = ns.find(n => (n.type || n.data?.kind) === 'source')?.data || {};
      const wr = ns.find(n => (n.type || n.data?.kind) === 'write')?.data || {};
      const last = await prisma.job.findFirst({ where: { flowId: f.id }, orderBy: { createdAt: 'desc' } });
      const s: any = f.schedule || {};
      return {
        id: f.id, name: f.name, slug: f.slug, status: f.status.toLowerCase(), version: f.version,
        source: src.connection || (src.file ? 'file' : null), target: wr.dataset || null,
        schedule: s, nextRunAt: s.cron && s.enabled !== false && f.status === 'PUBLISHED' ? nextRun(s.cron)?.toISOString() ?? null : null,
        lastRun: last ? { id: last.id, state: last.state, error: last.error, at: (last.finishedAt || last.createdAt).toISOString(),
          ms: last.startedAt && last.finishedAt ? last.finishedAt.getTime() - last.startedAt.getTime() : null,
          rows: (last.output as any)?.rowCount ?? null, rejected: (last.output as any)?.rejectedCount ?? null } : null,
      };
    }));
    ok(res, out);
  } catch (e) { next(e); }
});

r.get('/datasets', authMiddleware, async (req, res, next) => {
  try {
    const p = await assertProjectAccess(String(req.query.project_id), req.user!);
    // shared=1 (a project's own lists): its data sets plus those of the shared hub
    // all=1 (the shared Data Sets page): the hub's data sets and those of every project the caller can open
    let ids = [p.id]; const names = new Map<string, string>([[p.id, p.name]]);
    const hub = p.kind === 'INTEGRATION' ? p : await prisma.project.findFirst({ where: { workspaceId: p.workspaceId, kind: 'INTEGRATION' } });
    if (req.query.shared === '1' && hub && hub.id !== p.id) { ids.push(hub.id); names.set(hub.id, hub.name); }
    if (req.query.all === '1') {
      const others = await prisma.project.findMany({ where: { workspaceId: p.workspaceId, NOT: { id: p.id } }, select: { id: true, name: true } });
      for (const o of others) { try { await assertProjectAccess(o.id, req.user!); ids.push(o.id); names.set(o.id, o.name); } catch { /* not visible */ } }
    }
    const every = await prisma.dataset.findMany({ where: { projectId: { in: ids } }, orderBy: { slug: 'asc' } });
    // names=1: for a picker. Whether somebody may pick is decided project by project
    if (wantsNames(req.query)) {
      const rows = (await Promise.all(ids.map(id => namesOnly('dataset', id, every.filter(d => d.projectId === id), req.user!)))).flat();
      return ok(res, rows.map(d => ({ ...d, projectName: names.get(d.projectId), shared: d.projectId === hub?.id })));
    }
    const sets = await onlySeen('dataset', every, req.user!);
    const out = await Promise.all(sets.map(async d => {
      const latest = await prisma.datasetSnapshot.findFirst({ where: { datasetId: d.id }, orderBy: { createdAt: 'desc' } });
      const active = d.activeSnapshotId ? await prisma.datasetSnapshot.findUnique({ where: { id: d.activeSnapshotId } }) : null;
      return { id: d.id, projectId: d.projectId, project: d.projectId === p.id ? null : names.get(d.projectId), projectName: names.get(d.projectId), shared: d.projectId === hub?.id, slug: d.slug, name: d.name, keyFields: d.keyFields, rowCount: d.rowCount, format: d.format,
        active: active ? { id: active.id, at: active.createdAt.toISOString() } : null,
        latest: latest ? { id: latest.id, status: latest.status, at: latest.createdAt.toISOString() } : null,
        stale: !!latest && !!active && latest.id !== active.id && latest.status === 'REJECTED' };
    }));
    ok(res, out);
  } catch (e) { next(e); }
});

r.get('/datasets/:id', authMiddleware, async (req, res, next) => {
  try { ok(res, await datasetFor(req.params.id, req.user!)); } catch (e) { next(e); }
});

r.get('/executions/:id', authMiddleware, async (req, res, next) => {
  try {
    const e = await prisma.execution.findUnique({ where: { id: req.params.id }, include: BY_NAME });
    if (!e) throw new NotFoundError('Execution');
    await (await import('../platform/scope.js')).assertInScope((e.flow || e.rule)?.projectId ?? e.projectId, req.query.project_id as string | undefined, req.user!, 'Execution');
    await assertViewRun(e, req.user!);
    const shown = await (await import('../services/access.service.js')).inputsVisible(req.user!, e);
    ok(res, { ...e, ...(!shown && { input: null, trace: null, traceFull: null, lineage: null, inputHidden: true }), createdAt: e.createdAt.toISOString(), name: e.flow?.name || e.rule?.name || (e.projectId && (e.lineage as any)?.topicId ? (await prisma.topic.findUnique({ where: { id: (e.lineage as any).topicId }, select: { name: true } }))?.name : undefined), slug: e.flow?.slug || e.rule?.slug });
  } catch (err) { next(err); }
});

r.get('/flow-executions', authMiddleware, async (req, res, next) => {
  try {
    const { projectScope } = await import('../platform/scope.js');
    const ids = await projectScope(req.query.project_id as string, req.user!);
    const mine = { flow: { projectId: { in: ids } }, ...(await runsSeen(ids, req.user!)) };
    const LQ = await import('../platform/listquery.js');
    const env = LQ.wantsEnvelope(req.query as any);
    const page = env ? await LQ.runList<any>(prisma.execution, LQ.parseList(LQ.SPECS.decisions, req.query as any, mine), { include: { flow: { select: { name: true, slug: true } } } }) : null;
    const rows: any[] = page ? page.items : await prisma.execution.findMany({ where: mine, include: { flow: { select: { name: true, slug: true } } }, orderBy: { createdAt: 'desc' }, take: 100 });
    const items = rows.map(e => ({ id: e.id, flow: e.flow?.name, slug: e.flow?.slug, version: e.flowVersion, status: e.status, at: e.createdAt.toISOString(), ms: e.duration,
      summary: (e.output as any)?.summary || null, passed: (e.output as any)?.passed ?? null, environment: e.environment }));
    ok(res, page ? { ...page, items } : items);
  } catch (err) { next(err); }
});

r.post('/flows/:id/run', authMiddleware, async (req, res, next) => {
  try { const f = await flowFor(req.params.id, req.user!); ok(res, await runDataFlow(f.id, { trigger: `manual:${req.user!.email}` })); } catch (e) { next(e); }
});

r.post('/flows/:id/preview', authMiddleware, async (req, res, next) => {
  try { const f = await flowFor(req.params.id, req.user!, 'read'); ok(res, await runDataFlow(f.id, { preview: true, limit: Math.min(Number(req.body?.limit) || 100, 1000) })); } catch (e) { next(e); }
});

r.get('/flows/:id/next-run', authMiddleware, async (req, res, next) => {
  try {
    const f = await flowFor(req.params.id, req.user!, 'read');
    const cron = (f.schedule as any)?.cron;
    ok(res, { cron: cron || null, nextRunAt: cron && (f.schedule as any)?.enabled !== false ? nextRun(cron)?.toISOString() ?? null : null });
  } catch (e) { next(e); }
});

r.post('/events', authMiddleware, async (req, res, next) => {
  try {
    const { projectId, event } = req.body || {};
    if (!projectId || !event) throw new ValidationError('projectId and event required');
    const p = await assertEditAny(projectId, req.user!, ['integration', 'data']);   // an event starts the data flows that wait for it
    ok(res, await emitEvent(p.id, String(event)));
  } catch (e) { next(e); }
});

r.get('/datasets/:id/snapshots', authMiddleware, async (req, res, next) => {
  try { const d = await datasetFor(req.params.id, req.user!); ok(res, { dataset: d, snapshots: await ds.listSnapshots(d.id) }); } catch (e) { next(e); }
});

r.post('/datasets/:id/snapshots/:sid/activate', authMiddleware, async (req, res, next) => {
  try {
    const d = await datasetFor(req.params.id, req.user!, 'write'); await ds.activate(d.id, req.params.sid);
    // who may change it and not view it: a report holds what was worked out from the rows
    const all = await ds.listSnapshots(d.id), may = await mayView('dataset', [d], req.user); ok(res, may(d.id) ? all : all.map(({ qualityReport: _report, ...s }) => s));
  } catch (e) { next(e); }
});

r.get('/datasets/:id/snapshots/:sid/rows', authMiddleware, async (req, res, next) => {
  try {
    const d = await datasetFor(req.params.id, req.user!);
    const snap = await prisma.datasetSnapshot.findFirst({ where: { id: req.params.sid, datasetId: d.id }, select: { id: true } });
    if (!snap) throw new NotFoundError('Snapshot');
    ok(res, await ds.previewRows(snap.id, Math.min(Number(req.query.limit) || 100, 1000)));
  } catch (e) { next(e); }
});

r.get('/datasets/:id/lookup', authMiddleware, async (req, res, next) => {
  try { const d = await datasetFor(req.params.id, req.user!); if (!d.activeSnapshotId) throw new ValidationError('This data set has no rows yet'); ok(res, await ds.lookup(d.projectId, d.slug, String(req.query.key ?? ''))); } catch (e) { next(e); }
});

r.get('/datasets/:id/used-by', authMiddleware, async (req, res, next) => {
  try {
    const d = await datasetFor(req.params.id, req.user!);
    const needle = `"${d.slug}"`;
    const flows = (await prisma.flow.findMany({ where: { projectId: d.projectId }, select: { id: true, projectId: true, slug: true, name: true, kind: true, graph: true } })).filter(f => JSON.stringify(f.graph).includes(needle));
    const rules = (await prisma.rule.findMany({ where: { projectId: d.projectId }, select: { id: true, projectId: true, slug: true, name: true, definition: true } })).filter(x => JSON.stringify(x.definition).includes(needle));
    const [f1, r1] = [await onlySeen('flow', flows, req.user!), await onlySeen('rule', rules, req.user!)]; const hidden = flows.length + rules.length - f1.length - r1.length;
    // the count goes beside the list: a data set that looks unused may still be read by something of another team
    res.json({ success: true, hidden, data: [
      ...f1.map(f => ({ type: f.kind === 'DATA' ? 'data_flow' : 'decision_flow', id: f.id, slug: f.slug, name: f.name })),
      ...r1.map(x => ({ type: 'rule', id: x.id, slug: x.slug, name: x.name })),
    ] });
  } catch (e) { next(e); }
});

// ---- file templates
r.get('/file-templates', authMiddleware, async (req, res, next) => {
  try { const p = await assertProjectAccess(String(req.query.project_id), req.user!);
    if (!(await maySeeAny(p.id, req.user, ['data', 'integration']))) return ok(res, []);   // the layout of files that fill data sets, chosen in data flows
    ok(res, await prisma.fileTemplate.findMany({ where: { projectId: p.id }, orderBy: { code: 'asc' } })); } catch (e) { next(e); }
});
r.post('/file-templates', authMiddleware, async (req, res, next) => {
  try {
    const { projectId, code, name, spec } = req.body || {};
    if (!projectId || !code || !spec?.sheets) throw new ValidationError('projectId, code and spec.sheets required');
    const p = await assertEdit(projectId, req.user!, 'data');
    ok(res, await prisma.fileTemplate.create({ data: { projectId: p.id, code, name: name || code, spec } }), 201);
  } catch (e) { next(e); }
});
r.put('/file-templates/:id', authMiddleware, async (req, res, next) => {
  try {
    const t = await prisma.fileTemplate.findUnique({ where: { id: req.params.id } });
    if (!t) throw new NotFoundError('File template');
    await assertEdit(t.projectId, req.user!, 'data');
    const { name, spec } = req.body || {};
    ok(res, await prisma.fileTemplate.update({ where: { id: t.id }, data: { ...(name ? { name } : {}), ...(spec ? { spec, version: t.version + 1 } : {}) } }));
  } catch (e) { next(e); }
});
r.delete('/file-templates/:id', authMiddleware, async (req, res, next) => {
  try {
    const t = await prisma.fileTemplate.findUnique({ where: { id: req.params.id } });
    if (!t) throw new NotFoundError('File template');
    await assertEdit(t.projectId, req.user!, 'data');
    await prisma.fileTemplate.delete({ where: { id: t.id } }); ok(res, null);
  } catch (e) { next(e); }
});

export default r;
