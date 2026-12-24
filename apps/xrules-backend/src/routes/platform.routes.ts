// Studio API for the platform foundation: API Specs, reviews, executions/trace.
import { Router } from 'express';
import { authMiddleware } from '../middleware/auth.js';
import * as specs from '../services/apispecs.service.js';
import * as gov from '../services/governance.service.js';
import { invalidateRoutes } from './gateway.routes.js';
import { prisma } from '../config/database.js';
import { assertEdit, assertEditItem, assertProjectAccess } from '../services/_access.js';
import { assertEditAny, WORK_AREAS } from '../services/edit-any.js';
import { assertViewItem, assertViewRun, BY_NAME, mayViewIds, onlySeen, wantsNames } from '../services/view.js';
import { NotFoundError, ValidationError } from '../utils/errors.js';
import * as bulk from '../platform/bulk.js';
import { runTrigger, triggerConfig } from '../platform/triggers.js';
import { enqueue } from '../platform/queue.js';
import { mayRunCases, mayRunTests } from '../platform/reach-out.js';

import { projectScope, integrationProject, listAcross } from '../platform/scope.js';
const r = Router();
// the address callers use: public APIs live under /api/{tenant} on the public host (never under /_studio or /xrules-api)
const publicOrigin = (req: any) => `${req.headers['x-forwarded-proto'] || req.protocol}://${req.headers['x-forwarded-host'] || req.get('host')}`;
const ok = (res: any, data: any, status = 200) => res.status(status).json({ success: true, data });
const h = (fn: (req: any) => Promise<any>, status = 200) => async (req: any, res: any, next: any) => { try { ok(res, await fn(req), status); } catch (e) { next(e); } };

// ---- API Specs
r.get('/specs', authMiddleware, h(async req => { const rows = await listAcross(String(req.query.project_id), req.user, id => specs.list(id, req.user)); const LM = await import('../platform/listmem.js'); return LM.wantsEnvelope(req.query as any) ? LM.pageRows(rows as any[], req.query as any, ['name', 'basePath', 'tags']) : rows; }));
r.post('/specs', authMiddleware, h(req => specs.create(req.body, req.user), 201));
r.get('/specs/:id', authMiddleware, h(req => specs.get(req.params.id, req.user)));
r.put('/specs/:id', authMiddleware, h(async req => { const s = await specs.update(req.params.id, req.body, req.user); invalidateRoutes(); return s; }));
r.delete('/specs/:id', authMiddleware, h(async req => { const out = await specs.remove(req.params.id, req.user); invalidateRoutes(); return out; }));
r.post('/specs/:id/publish', authMiddleware, h(async req => { const s = await specs.publish(req.params.id, req.user, req.body?.message); invalidateRoutes(); (await import('./publicTenant.routes.js')).invalidatePublic(); return s; }));
// field-level spec: operations, draft schemas, diff, OpenAPI 3.1, import/export
const AO = () => import('../services/apiops.service.js');
r.get('/specs/:id/spec', authMiddleware, h(async req => (await AO()).view(req.params.id, req.user)));
r.put('/specs/:id/spec/draft', authMiddleware, h(async req => (await AO()).saveDraft(req.params.id, req.body || {}, req.user)));
r.delete('/specs/:id/spec/draft', authMiddleware, h(async req => (await AO()).discardDraft(req.params.id, req.user)));
r.put('/specs/:id/details', authMiddleware, h(async req => (await AO()).saveDetails(req.params.id, req.body || {}, req.user)));
r.post('/specs/:id/spec/generate', authMiddleware, h(async req => (await AO()).generate(req.params.id, String(req.body?.operationId || ''), req.user)));
r.post('/specs/:id/spec/import', authMiddleware, h(async req => (await AO()).importDoc(String(req.body?.text || ''), req.body?.path)));
r.post('/specs/:id/operations/target', authMiddleware, h(async req => { const v = await (await AO()).addTargetOperation(req.params.id, req.body || {}, req.user); invalidateRoutes(); return v; }));
r.post('/operations/:opId/move', authMiddleware, h(async req => { const v = await (await AO()).moveOperation(req.params.opId, String(req.body?.toSpecId || ''), req.user); invalidateRoutes(); (await import('./publicTenant.routes.js')).invalidatePublic(); return v; }));
r.get('/specs/:id/openapi31.:ext(json|yaml)', authMiddleware, async (req: any, res, next) => { try { const A = await AO(); const d = await A.specOpenapi(req.params.id, req.user, publicOrigin(req)); if (req.params.ext === 'yaml') res.type('application/yaml').send(A.toYaml(d)); else res.json(d); } catch (e) { next(e); } });
r.get('/specs/:id/openapi.json', authMiddleware, async (req, res, next) => { try { await specs.get(req.params.id, req.user!); res.json(await specs.openapi(req.params.id, publicOrigin(req))); } catch (e) { next(e); } });
r.post('/specs/:id/operations', authMiddleware, h(req => specs.addOperation(req.params.id, req.body, req.user), 201));
r.put('/operations/:opId', authMiddleware, h(req => specs.updateOperation(req.params.opId, req.body, req.user)));
r.delete('/operations/:opId', authMiddleware, h(async req => { await specs.removeOperation(req.params.opId, req.user); invalidateRoutes(); return null; }));
r.post('/operations/:opId/try', authMiddleware, h(req => specs.tryOperation(req.params.opId, req.body || {}, req.user)));

// ---- Release units: product / scorecard / model / shared rule / API rule / integration releases per environment
const UNITS = () => import('../platform/units.js');
r.get('/units', authMiddleware, h(async req => (await UNITS()).overview(String(req.query.project_id), req.user)));
r.get('/units/graph', authMiddleware, h(async req => (await UNITS()).graph(String(req.query.project_id), req.user)));
r.get('/units/releases', authMiddleware, h(async req => (await UNITS()).listReleases(String(req.query.project_id), req.user, req.query.unit ? String(req.query.unit) : undefined)));
r.post('/units/releases', authMiddleware, h(async req => (await UNITS()).createRelease(req.body, req.user), 201));
r.get('/units/releases/:id', authMiddleware, h(async req => (await UNITS()).getRelease(req.params.id, req.user)));
r.get('/units/releases/:id/report', authMiddleware, async (req: any, res: any, next: any) => { try { const u = await UNITS(); const x = await u.report(req.params.id, req.user); if (req.query.format === 'md') { res.setHeader('Content-Type', 'text/markdown; charset=utf-8'); res.setHeader('Content-Disposition', `attachment; filename="release-report-${req.params.id}.md"`); res.send(u.reportMarkdown(x)); return; } ok(res, x); } catch (e) { next(e); } });
r.get('/units/releases/:id/export', authMiddleware, async (req: any, res: any, next: any) => { try { const f = await (await UNITS()).exportRelease(req.params.id, req.user); res.setHeader('Content-Disposition', `attachment; filename="${String(f.release.name).replace(/[^A-Za-z0-9._-]+/g, '-')}.xrb"`); res.json(f); } catch (e) { next(e); } });
r.post('/units/releases/:id/send-to-all', authMiddleware, h(async req => (await UNITS()).sendToAll(req.params.id, req.user), 201));
r.post('/units/adopt', authMiddleware, h(async req => (await UNITS()).adopt(req.body, req.user), 201));
r.post('/units/activate', authMiddleware, h(async req => (await UNITS()).requestActivate(req.body, req.user), 201));
r.post('/units/plan/cancel', authMiddleware, h(async req => (await UNITS()).cancelPlan(req.body, req.user)));
r.post('/units/canary/complete', authMiddleware, h(async req => (await UNITS()).completeCanary(req.body, req.user)));
r.post('/units/rollback', authMiddleware, h(async req => (await UNITS()).requestRollback(req.body, req.user), 201));
r.post('/units/import', authMiddleware, h(async req => (await UNITS()).importRelease(req.body, req.user)));
r.post('/units/decide', authMiddleware, h(async req => (await UNITS()).decide(req.body, req.user)));
r.post('/units/classify', authMiddleware, h(async req => (await UNITS()).classify(req.body, req.user)));
r.post('/units/watch/check', authMiddleware, h(async () => ({ handled: await (await UNITS()).checkWatches() })));
r.get('/units/env-values', authMiddleware, h(async req => (await UNITS()).envValues(String(req.query.project_id), String(req.query.env), req.user)));
r.put('/units/env-values', authMiddleware, h(async req => (await UNITS()).setEnvValues(req.body, req.user)));

// ---- Release & governance: bundles, release compare / rollback, live parameters, CI
const OPS = () => import('../platform/ops.js');
r.get('/ops/export', authMiddleware, async (req: any, res: any, next: any) => {
  try {
    const o = await OPS(); const q = { projectId: req.query.project_id, product: req.query.product, releaseId: req.query.release_id, parts: req.query.parts };
    const b = await o.exportBundle(q as any, req.user);
    const base = `${(b.source.project || 'project').replace(/[^A-Za-z0-9._-]+/g, '-')}${b.source.release ? '-' + String(b.source.release).replace(/[^A-Za-z0-9._-]+/g, '-') : ''}${b.source.product ? '-' + String(b.source.product).replace(/[^A-Za-z0-9._-]+/g, '-') : ''}${b.leftOut ? '-not-complete' : ''}`;
    if (req.query.format === 'zip') { const buf = await o.toZip(b); res.setHeader('Content-Type', 'application/zip'); res.setHeader('Content-Disposition', `attachment; filename="${base}.zip"`); res.send(buf); return; }
    if (req.query.format === 'json') { res.setHeader('Content-Disposition', `attachment; filename="${base}.json"`); res.json(b); return; }
    ok(res, b);
  } catch (e) { next(e); }
});
r.post('/ops/preview', authMiddleware, h(async req => { const o = await OPS(); return o.previewImport(String(req.body.projectId), await o.readBundle(req.body), req.user); }));
r.post('/ops/import', authMiddleware, h(async req => { const o = await OPS(); return o.applyBundle(String(req.body.projectId), await o.readBundle(req.body), req.user, { skip: req.body.skip, publish: !!req.body.publish, message: req.body.message }); }));
r.post('/ops/validate', authMiddleware, h(async req => { const o = await OPS(); return o.validate(req.body.projectId, await o.readBundle(req.body), req.user); }));
r.post('/ops/test', authMiddleware, async (req: any, res: any, next: any) => { try { await mayRunCases({ projectId: (await assertProjectAccess(String(req.body.projectId), req.user)).id }, req.user); const out = await (await OPS()).runSuites(String(req.body.projectId), req.user, req.body.failOn === 'regressions' ? 'regressions' : 'any'); res.status(out.ok ? 200 : 422).json({ success: out.ok, data: out }); } catch (e) { next(e); } });
r.post('/ops/promote', authMiddleware, h(async req => (await OPS()).promote(req.body, req.user)));
r.post('/ops/publish', authMiddleware, h(async req => (await import('../platform/integration.js')).publishToDb(req.body, req.user), 201));
r.get('/ops/compare', authMiddleware, h(async req => (await OPS()).compareReleases(String(req.query.from), String(req.query.to), req.user)));
r.post('/ops/rollback', authMiddleware, h(async req => (await OPS()).requestRollback(String(req.body.releaseId), req.body.note, req.user), 201));
r.get('/live-params', authMiddleware, h(async req => (await OPS()).liveParams(String(req.query.project_id), req.user)));
r.post('/live-params/tunable', authMiddleware, h(async req => (await OPS()).markTunable(req.body, req.user)));
r.post('/live-params/impact', authMiddleware, h(async req => (await OPS()).impact(req.body, req.user)));
r.post('/live-params/request', authMiddleware, h(async req => (await OPS()).requestChange(req.body, req.user), 201));

// ---- Models: Validation signs off a trained or imported version before an approver publishes it (POST /models/versions/:id/publish)
r.post('/models/versions/:vid/signoff', authMiddleware, h(async req => (await import('../platform/ml.js')).signOffVersion(req.params.vid, req.body?.note, req.user)));

// ---- Reviews
// ---- Topics (business units)
r.get('/vocabulary-usage', authMiddleware, h(async req => (await import('../platform/links.js')).termUsage(String(req.query.project_id), req.user)));
r.get('/links/:kind/:id', authMiddleware, h(async req => (await import('../platform/links.js')).links(req.params.kind === 'flow' ? 'flow' : 'rule', req.params.id, req.user)));
r.get('/home', authMiddleware, h(async req => (await import('../platform/home.js')).home(req.user)));
r.get('/data-requests', authMiddleware, h(async req => (await import('../platform/home.js')).listRequests(String(req.query.project_id), req.user)));
r.post('/data-requests', authMiddleware, h(async req => (await import('../platform/home.js')).requestData(req.body, req.user), 201));
r.post('/data-requests/:id/close', authMiddleware, h(async req => (await import('../platform/home.js')).closeRequest(req.params.id, req.body, req.user)));
// ---- Library (shared decisions and calculations), settings tables, new product from a product
const LIB = () => import('../platform/library.js'); const SET = () => import('../platform/product-settings.js');
r.get('/library', authMiddleware, h(async req => (await LIB()).list(String(req.query.project_id), req.user)));
r.get('/library/duplicates', authMiddleware, h(async req => (await LIB()).duplicates(String(req.query.project_id), req.user)));
r.post('/library/move', authMiddleware, h(async req => (await LIB()).moveToLibrary(req.body, req.user), 201));
r.post('/library/reference', authMiddleware, h(async req => (await LIB()).reference(req.body, req.user), 201));
r.post('/library/:id/rename', authMiddleware, h(async req => (await LIB()).rename(req.params.id, req.body || {}, req.user)));
r.get('/library/:id/ripple', authMiddleware, h(async req => (await LIB()).ripple(req.params.id, req.user)));
r.get('/library/ref/:ruleId', authMiddleware, h(async req => (await LIB()).info(req.params.ruleId, req.user)));
r.post('/library/ref/:ruleId', authMiddleware, h(async req => (await LIB()).setRef(req.params.ruleId, req.body || {}, req.user)));
r.post('/library/ref/:ruleId/line', authMiddleware, h(async req => (await LIB()).toggleLine(req.params.ruleId, req.body || {}, req.user)));
r.get('/library/ref/:ruleId/difference', authMiddleware, h(async req => (await LIB()).versionDiff(req.params.ruleId, req.user)));
r.post('/library/ref/:ruleId/take', authMiddleware, h(async req => (await LIB()).takeNew(req.params.ruleId, req.body || {}, req.user)));
r.post('/products/new', authMiddleware, h(async req => (await LIB()).newProduct(req.body, req.user), 201));
r.get('/settings-table', authMiddleware, h(async req => (await SET()).list(String(req.query.project_id), req.user)));
r.post('/settings-table', authMiddleware, h(async req => (await SET()).save(req.body, req.user)));
r.post('/settings-table/remove', authMiddleware, h(async req => (await SET()).remove(req.body?.ids || [], req.user)));
r.post('/settings-table/restore', authMiddleware, h(async req => (await SET()).restore(req.body?.ids || [], req.user)));
r.post('/settings-table/make', authMiddleware, h(async req => (await SET()).makeSetting(req.body, req.user), 201));
r.post('/settings-table/make-pair', authMiddleware, h(async req => (await SET()).makeSettingPair(req.body, req.user), 201));
r.get('/topics/templates', authMiddleware, h(async () => (await import('../platform/topic-templates.js')).list()));
r.post('/topics/start', authMiddleware, h(async req => (await import('../platform/topic-templates.js')).start(req.body, req.user), 201));
r.get('/topics', authMiddleware, h(async req => { const rows = await (await import('../platform/topics.js')).list(String(req.query.project_id), req.user, wantsNames(req.query)); const LM = await import('../platform/listmem.js'); return LM.wantsEnvelope(req.query as any) ? LM.pageRows(rows as any[], req.query as any, ['name', 'goal', 'product', 'tags']) : rows; }));
r.post('/topics', authMiddleware, h(async req => (await import('../platform/topics.js')).create(req.body, req.user), 201));
r.get('/topics/:id', authMiddleware, h(async req => (await import('../platform/topics.js')).get(req.params.id, req.user)));
r.post('/topics/:id/update', authMiddleware, h(async req => (await import('../platform/topics.js')).update(req.params.id, req.body, req.user)));
r.post('/topics/:id/remove', authMiddleware, h(async req => (await import('../platform/topics.js')).remove(req.params.id, req.user)));
r.post('/topics/assign', authMiddleware, h(async req => (await import('../platform/topics.js')).assign(req.body, req.user)));
// the products a project's decision gateway routes to (slug → the topic that answers it), for Try request
r.get('/gateway/products', authMiddleware, h(async req => { const pid = String(req.query.project_id || ''); await assertProjectAccess(pid, req.user); return [...(await (await import('../platform/gateway-flow.js')).routes(pid)).values()].map(x => ({ product: x.product, topicId: x.topicId, name: x.name })); }));
r.post('/topics/:id/run', authMiddleware, h(async req => { const t = await prisma.topic.findFirst({ where: { id: req.params.id, deletedAt: null } }); if (!t) throw new NotFoundError('Product'); await mayRunTests('topic', t.id, t.projectId, req.user); await assertViewItem('topic', t.id, req.user); return (await import('../platform/topic-run.js')).runTopic(t.id, req.body?.input || {}, { run: { projectId: t.projectId, userId: req.user.userId } }); }));
r.post('/topics/:id/tests/run', authMiddleware, h(async req => { const t = await prisma.topic.findFirst({ where: { id: req.params.id, deletedAt: null } }); if (!t) throw new NotFoundError('Product'); await mayRunTests('topic', t.id, t.projectId, req.user); const m = await import('../platform/testing.js'); return req.query.wait === '1' ? m.runForTarget('topic', t.id, req.user?.userId) : m.startRun('topic', t.id, req.user?.userId); }));
r.get('/topics/:id/tests/run', authMiddleware, h(async req => { const t = await prisma.topic.findFirst({ where: { id: req.params.id, deletedAt: null } }); if (!t) throw new NotFoundError('Product'); await assertProjectAccess(t.projectId, req.user); return (await import('../platform/testing.js')).runState('topic', t.id); }));
r.post('/tests/remove', authMiddleware, h(async req => (await import('../platform/topic-run.js')).stampCases(req.body?.ids, req.user, true)));
r.post('/tests/restore', authMiddleware, h(async req => (await import('../platform/topic-run.js')).stampCases(req.body?.ids, req.user, false)));
r.post('/tests/import', authMiddleware, h(async req => (await import('../platform/topic-run.js')).importCases(req.body, req.user), 201));
r.post('/topics/:id/api', authMiddleware, h(async req => (await import('../platform/topic-api.js')).exposeTopic(req.params.id, req.body || {}, req.user)));
r.post('/topics/:id/decide', authMiddleware, h(async req => (await import('../platform/integration.js')).decide(req.params.id, req.body || {}, req.user, { ip: req.ip, ua: req.headers['user-agent'] })));
r.post('/topics/:id/simulate', authMiddleware, h(async req => (await import('../platform/topics.js')).simulate(req.params.id, req.body, req.user)));
r.post('/topics/:id/baseline', authMiddleware, h(async req => (await import('../platform/topics.js')).takeBaseline(req.params.id, req.body || {}, req.user)));
r.post('/topics/:id/impact', authMiddleware, h(async req => (await import('../platform/topics.js')).impact(req.params.id, req.body || {}, req.user)));
r.get('/reviews', authMiddleware, h(req => gov.list(String(req.query.project_id), req.user, req.query.status as string | undefined)));
r.get('/reviews/counts', authMiddleware, h(req => gov.counts(String(req.query.project_id || '_all'), req.user)));
r.get('/reviews/:id/gate', authMiddleware, h(req => gov.gate(req.params.id, req.user)));
r.post('/topics/:id/submit', authMiddleware, h(async req => (await import('../platform/topics.js')).submitProduct(req.params.id, req.body || {}, req.user), 201));
r.get('/topics/:id/readiness', authMiddleware, h(async req => (await import('../platform/topics.js')).readiness(req.params.id, req.user)));
r.post('/reviews', authMiddleware, h(req => gov.submit(req.body, req.user), 201));
const LV = () => import('../platform/listviews.js');
r.put('/tags/:kind/:id', authMiddleware, h(async req => (await LV()).setTags(req.params.kind, req.params.id, req.body?.tags, req.user)));
r.get('/tags', authMiddleware, h(async req => (await LV()).allTags(req.user)));
r.get('/list-views', authMiddleware, h(async req => (await LV()).list(String(req.query.list || ''), req.user)));
r.get('/list-views/pinned', authMiddleware, h(async req => (await LV()).pinned(req.user)));
r.post('/list-views', authMiddleware, h(async req => (await LV()).create(req.body, req.user), 201));
r.patch('/list-views/:id', authMiddleware, h(async req => (await LV()).update(req.params.id, req.body || {}, req.user)));
r.post('/list-views/:id', authMiddleware, h(async req => (await LV()).update(req.params.id, req.body || {}, req.user)));
r.delete('/list-views/:id', authMiddleware, h(async req => (await LV()).remove(req.params.id, req.user)));
r.get('/reviews/:id/comments', authMiddleware, h(req => gov.comments(req.params.id, req.user)));
r.post('/reviews/:id/comments', authMiddleware, h(req => gov.comment(req.params.id, req.body?.text, req.user), 201));
r.post('/reviews/:id/withdraw', authMiddleware, h(req => gov.withdraw(req.params.id, req.body?.note, req.user)));
r.post('/reviews/:id/signoff', authMiddleware, h(req => gov.signOff(req.params.id, req.body?.note, req.user)));
r.post('/reviews/:id/approve', authMiddleware, h(req => gov.decide(req.params.id, 'APPROVED', req.body?.note, req.user)));
r.post('/reviews/:id/reject', authMiddleware, h(req => gov.decide(req.params.id, 'REJECTED', req.body?.note, req.user)));
r.get('/audit', authMiddleware, h(req => gov.trail(String(req.query.project_id), req.user, { take: Number(req.query.take) || undefined, before: req.query.before as string | undefined, list: req.query as any })));

// ---- Execution + Rule Trace
r.get('/executions/:id/trace', authMiddleware, h(async req => {
  const e = await prisma.execution.findUnique({ where: { id: req.params.id }, include: BY_NAME });
  if (!e) throw new NotFoundError('Execution');
  await (await import('../platform/scope.js')).assertInScope((e.flow || e.rule)?.projectId ?? e.projectId, req.query.project_id as string | undefined, req.user, 'Execution');
  await assertViewRun(e, req.user);
  const shown = await (await import('../services/access.service.js')).inputsVisible(req.user, e);
  if (!shown) return { id: e.id, full: null, trace: null, findings: e.findings, lineage: null, ms: e.duration, status: e.status, error: e.error, targetType: e.targetType, requestId: e.requestId, inputHidden: true };
  return { id: e.id, full: e.traceFull, trace: e.trace, findings: e.findings, lineage: e.lineage, ms: e.duration, status: e.status, error: e.error, targetType: e.targetType, requestId: e.requestId };
}));

// ---- Bulk Runs
// dashboards (platform/dashboards.ts): one module for simulation results, live decisions, outcomes, tests and changes
const DB = () => import('../platform/dashboards.js');
r.get('/dashboards', authMiddleware, h(async req => (await DB()).list(String(req.query.project_id), req.user, { topicId: req.query.topic_id ? String(req.query.topic_id) : undefined, kind: req.query.kind ? String(req.query.kind) : undefined })));
r.get('/dashboards/templates', authMiddleware, h(async req => (await DB()).templates(req.query.kind ? String(req.query.kind) : undefined)));
r.get('/dashboards/home', authMiddleware, h(async req => (await DB()).home(req.user)));
r.get('/dashboards/pinned', authMiddleware, h(async req => (await DB()).pinned(String(req.query.project_id), req.user)));
r.get('/dashboards/pref', authMiddleware, h(async req => (await DB()).pref(String(req.query.scope), req.user)));
r.post('/dashboards/pref', authMiddleware, h(async req => (await DB()).pref(String(req.body?.scope), req.user, String(req.body?.dashboardId || ''))));
r.post('/dashboards/fields', authMiddleware, h(async req => (await DB()).fields(String(req.body?.projectId), req.body?.source, req.user)));
r.post('/dashboards/query', authMiddleware, h(async req => (await DB()).query(req.body, req.user)));
r.post('/dashboards/values', authMiddleware, h(async req => (await DB()).values(req.body, req.user)));
r.post('/dashboards/marks', authMiddleware, h(async req => (await DB()).marks(req.body, req.user)));
r.post('/dashboards/export', authMiddleware, h(async req => (await DB()).exportXlsx(req.body, req.user)));
r.post('/dashboards', authMiddleware, h(async req => (await DB()).save(req.body, req.user)));
r.get('/dashboards/:id', authMiddleware, h(async req => (await DB()).get(req.params.id, req.user)));
r.post('/dashboards/:id/remove', authMiddleware, h(async req => (await DB()).remove(req.params.id, req.user)));
r.post('/dashboards/:id/report', authMiddleware, h(async req => (await DB()).sendReport(req.params.id, req.user)));
// large-scale simulation (platform/simulation.ts): a topic over a whole dataset, version A vs version B
const SIM = () => import('../platform/simulation.js');
r.get('/sim-runs', authMiddleware, h(async req => (await SIM()).list(String(req.query.project_id), req.user, req.query.topic_id ? String(req.query.topic_id) : undefined)));
r.get('/sim-runs/options', authMiddleware, h(async req => (await SIM()).options(String(req.query.topic_id), req.user)));
r.get('/sim-runs/fields', authMiddleware, h(async req => (await SIM()).fields(String(req.query.project_id), String(req.query.dataset), req.user)));
r.post('/sim-runs', authMiddleware, h(async req => (await SIM()).create(req.body, req.user), 201));
r.post('/sim-runs/check', authMiddleware, h(async req => (await SIM()).check(req.body, req.user)));
r.post('/sim-runs/files', authMiddleware, h(async req => (await SIM()).fileStart(req.body, req.user), 201));
r.post('/sim-runs/files/:id/part', authMiddleware, h(async req => (await SIM()).filePart(req.params.id, req.body, req.user)));
r.post('/sim-runs/files/:id/done', authMiddleware, h(async req => (await SIM()).fileDone(req.params.id, req.user)));
r.post('/sim-runs/fields', authMiddleware, h(async req => (await SIM()).fields(String(req.body?.projectId), String(req.body?.source?.dataset || ''), req.user, req.body?.source)));
r.post('/sim-runs/datasets/scale', authMiddleware, h(async req => (await import('../platform/decision-sets.js')).scaleSet(req.body, req.user), 201));
r.get('/sim-runs/:id', authMiddleware, h(async req => (await SIM()).get(req.params.id, req.user)));
r.get('/sim-runs/:id/swaps', authMiddleware, h(async req => (await SIM()).swaps(req.params.id, req.user, req.query.dir === 'da' ? 'da' : 'ad', req.query.vs ? Number(req.query.vs) : undefined)));
r.post('/sim-runs/:id/:action(pause|resume|cancel)', authMiddleware, h(async req => (await SIM()).setStatus(req.params.id, req.params.action, req.user)));
r.post('/sim-runs/:id/schedule', authMiddleware, h(async req => (await SIM()).schedule(req.params.id, req.body || {}, req.user)));
r.post('/sim-runs/:id/attach', authMiddleware, h(async req => (await SIM()).attach(req.params.id, String(req.body?.reviewId), req.user, !!req.body?.detach, req.body?.snapshot)));
r.get('/bulk', authMiddleware, h(req => bulk.list(String(req.query.project_id), req.user)));
r.post('/bulk', authMiddleware, h(async req => { if (req.body?.projectId) await (await import('../services/access.service.js')).assertCapable(req.user, 'run_bulk', { projectId: String(req.body.projectId) }); return bulk.createBulkRun(req.body, req.user); }, 201));
r.get('/bulk/:id', authMiddleware, h(req => bulk.get(req.params.id, req.user)));
r.post('/bulk/:id/:action(pause|resume|cancel|retry_errors)', authMiddleware, h(req => bulk.setStatus(req.params.id, req.params.action, req.user)));
r.get('/bulk/:id/rows', authMiddleware, h(req => bulk.rows(req.params.id, req.user, { status: req.query.status, offset: Number(req.query.offset) || 0, limit: Number(req.query.limit) || 100 })));
r.get('/bulk/:id/compare/:other', authMiddleware, h(req => bulk.compare(req.params.id, req.params.other, req.user)));
r.get('/bulk/:id/results.csv', authMiddleware, async (req: any, res, next) => {
  try {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="bulk-${req.params.id}.csv"`);
    for await (const chunk of bulk.resultsCsv(req.params.id, req.user)) res.write(chunk);
    res.end();
  } catch (e) { next(e); }
});

// ---- Simulations
r.post('/simulations/backtest', authMiddleware, h(req => bulk.backtest(req.body, req.user), 201));
r.put('/flows/:id/challenger', authMiddleware, h(async req => {
  const f = await prisma.flow.findUnique({ where: { id: req.params.id } }); if (!f) throw new NotFoundError('Flow');
  await assertEditItem('decision_flow', f.id, req.user);
  const b = req.body || {};
  const challenger = b.off ? null : { draft: b.version ? false : true, version: b.version, sampleRate: Math.min(Math.max(Number(b.sampleRate ?? 0.1), 0), 1), until: b.until || null, startedAt: new Date().toISOString(), by: req.user.email };
  await prisma.flow.update({ where: { id: f.id }, data: { challenger: challenger as any } });
  await gov.audit(f.projectId, req.user, 'flow.challenger', 'decision_flow', f.id, { name: f.name, challenger });
  return { challenger };
}));
r.get('/flows/:id/challenger', authMiddleware, h(async req => {
  const f = await prisma.flow.findUnique({ where: { id: req.params.id } }); if (!f) throw new NotFoundError('Flow');
  await assertProjectAccess(f.projectId, req.user); await assertViewItem('flow', f.id, req.user);
  const { challengerSummary } = await import('../platform/runner.js');
  return { challenger: f.challenger, summary: await challengerSummary(f.id) };
}));

// ---- Tests (every target)
r.get('/tests', authMiddleware, h(async req => { const rows = await (await import('../platform/testing.js')).listCases(String(req.query.project_id), req.user, { targetType: req.query.targetType, targetId: req.query.targetId, suiteId: req.query.suiteId } as any); const LM = await import('../platform/listmem.js'); return LM.wantsEnvelope(req.query as any) ? LM.pageRows(rows as any[], req.query as any, ['name']) : rows; }));
r.post('/tests', authMiddleware, h(async req => (await import('../platform/testing.js')).createCase(req.body, req.user), 201));
r.post('/tests/sheet', authMiddleware, h(async req => (await import('../platform/testing.js')).saveSheet(req.body, req.user)));
r.get('/tests/target/:type/:id', authMiddleware, h(async req => (await import('../platform/testing.js')).listForTarget(req.params.type, req.params.id, req.user)));
r.put('/tests/:id', authMiddleware, h(async req => (await import('../platform/testing.js')).updateCase(req.params.id, req.body, req.user)));
r.get('/tests/:id/cause', authMiddleware, h(async req => (await import('../platform/case-changes.js')).whyFails(req.params.id, req.user)));   // why it fails: what is another one since it passed
r.post('/tests/:id/run', authMiddleware, h(async req => {
  const c = await prisma.testCase.findUnique({ where: { id: req.params.id }, select: { projectId: true, targetType: true, targetId: true, ruleId: true } }); if (!c) throw new NotFoundError('Test case');
  await mayRunTests(c.targetType || 'rule', String(c.targetId || c.ruleId || ''), c.projectId, req.user);
  return (await import('../platform/testing.js')).runCase(req.params.id, req.user);
}));
// sending this rule or flow for approval will run test cases that write or send: how many, and which drafts are left out
r.get('/tests/target/:type/:id/sending', authMiddleware, h(async req => ({ again: await (await import('../platform/testing.js')).runsBeforeAsking(req.params.type, req.params.id, req.user) })));
r.post('/tests/target/:type/:id/run', authMiddleware, h(async req => (await import('../platform/testing.js')).runAsked(req.params.type, req.params.id, req.user, req.body || {})));
r.get('/test-runs', authMiddleware, h(async req => {
  const ids = await projectScope(req.query.project_id as string, req.user);
  if (req.query.kind === 'topic') {
    // everyone in the project sees how the cases went; canView = this person may open the rule or product itself
    const rows = await (await import('../platform/testing.js')).topicRuns(ids);
    const may = Object.fromEntries(await Promise.all((['topic', 'rule'] as const).map(async k => [k, await mayViewIds(k, rows.filter(x => x.targetType === k).map(x => x.targetId), req.user)] as const)));
    return rows.map(x => ({ ...x, canView: may[x.targetType](x.targetId) }));
  }
  return prisma.testRun.findMany({ where: { testSuite: { projectId: { in: ids } } }, include: { testSuite: { select: { name: true } } }, orderBy: { createdAt: 'desc' }, take: 100 });
}));
r.get('/suites', authMiddleware, h(async req => {
  const ids = await projectScope(req.query.project_id as string, req.user);
  return prisma.testSuite.findMany({ where: { projectId: { in: ids }, deletedAt: null }, orderBy: { name: 'asc' } });
}));
r.post('/suites', authMiddleware, h(async req => {
  // a suite created on the tenant-level Testing screen belongs to the tenant's first decision project it targets later; default: integration hub
  const p = req.body.projectId && req.body.projectId !== '_all' ? await assertEditAny(req.body.projectId, req.user, WORK_AREAS)
    : await assertEditAny((await integrationProject((req.user as any).tenant.id)).id, req.user, WORK_AREAS);
  const slug = String(req.body.name).toLowerCase().replace(/[^a-z0-9]+/g, '-') || `suite-${Date.now()}`;
  const s = await prisma.testSuite.create({ data: { projectId: p.id, name: req.body.name, slug, description: req.body.description } });
  await gov.audit(p.id, req.user, 'suite.create', 'test_suite', s.id, { name: s.name });
  return s;
}, 201));
r.post('/suites/:id/remove', authMiddleware, h(async req => {
  // stamped, not erased: the suite and its past runs stay; it no longer lists or runs at night
  const s = await prisma.testSuite.findUnique({ where: { id: req.params.id } }); if (!s) throw new Error('Suite not found');
  await assertEditAny(s.projectId, req.user, WORK_AREAS);
  await prisma.testSuite.update({ where: { id: s.id }, data: { deletedAt: new Date() } });
  await gov.audit(s.projectId, req.user, 'suite.remove', 'test_suite', s.id, { name: s.name });
  return { removed: s.id };
}));
r.post('/suites/:id/run', authMiddleware, h(async req => {
  const s = await prisma.testSuite.findUnique({ where: { id: req.params.id }, select: { projectId: true } }); if (!s) throw new NotFoundError('Test suite');
  await assertProjectAccess(s.projectId, req.user); await mayRunCases({ suiteIds: { has: req.params.id } }, req.user);
  return (await import('../platform/testing.js')).runSuite(req.params.id, req.user);
}));

// ---- Vocabulary + Rule Cowork
r.get('/vocabulary', authMiddleware, h(async req => (await import('../platform/vocabulary.js')).listTerms(String(req.query.project_id), req.user)));
r.get('/vocabulary/suggest', authMiddleware, h(async req => (await import('../platform/vocabulary.js')).suggest(String(req.query.project_id), req.user)));
r.post('/vocabulary/bulk', authMiddleware, h(async req => (await import('../platform/vocabulary.js')).bulkTerms(req.body, req.user), 201));
r.get('/value-sets', authMiddleware, h(async req => (await import('../platform/value-sets.js')).listSets(String(req.query.project_id), req.user)));
r.post('/value-sets', authMiddleware, h(async req => (await import('../platform/value-sets.js')).saveSet(req.body, req.user), 201));
r.post('/value-sets/:id/remove', authMiddleware, h(async req => { await (await import('../platform/value-sets.js')).removeSet(req.params.id, req.user); return null; }));
r.post('/value-sets/:id/restore', authMiddleware, h(async req => (await import('../platform/value-sets.js')).restoreSet(req.params.id, req.user)));
r.get('/value-sets/:id/usage', authMiddleware, h(async req => (await import('../platform/value-sets.js')).setUsage(req.params.id, req.user)));
r.get('/reasons', authMiddleware, h(async req => (await import('../platform/reasons.js')).list(String(req.query.project_id), req.user)));
r.post('/reasons', authMiddleware, h(async req => (await import('../platform/reasons.js')).save(req.body, req.user), 201));
r.post('/reasons/bulk', authMiddleware, h(async req => (await import('../platform/reasons.js')).bulk(req.body, req.user), 201));
r.post('/reasons/:id/remove', authMiddleware, h(async req => (await import('../platform/reasons.js')).remove(req.params.id, req.user)));
r.post('/topics/:id/stages', authMiddleware, h(async req => (await import('../platform/topics.js')).setStages(req.params.id, req.body, req.user)));
r.post('/vocabulary/ensure', authMiddleware, h(async req => (await import('../platform/vocabulary.js')).ensureTerms(req.body, req.user)));
r.post('/vocabulary/add-value', authMiddleware, h(async req => (await import('../platform/vocabulary.js')).addValue(req.body, req.user)));
r.post('/vocabulary', authMiddleware, h(async req => {
  const w = await (await import('../platform/vocabulary.js')).upsertTerm(req.body, req.user);
  return { ...w, note: await (await import('../platform/product-live.js')).keptNote(w.projectId) };
}, 201));
r.delete('/vocabulary/:id', authMiddleware, h(async req => { await (await import('../platform/vocabulary.js')).deleteTerm(req.params.id, req.user); return null; }));
r.post('/vocabulary/check', authMiddleware, h(async req => (await import('../platform/vocabulary.js')).check(req.body.projectId, req.body.sentence, req.user)));
r.post('/vocabulary/rules', authMiddleware, h(async req => (await import('../platform/vocabulary.js')).saveRule(req.body, req.user), 201));
r.post('/cowork/draft', authMiddleware, h(async req => (await import('../platform/cowork.js')).draft(req.body, req.user)));
r.post('/cowork/apply', authMiddleware, h(async req => (await import('../platform/cowork.js')).apply(req.body, req.user), 201));

// ---- Monitor
// ---- Explore: decisions and simulation rows like a log stream (the source is chosen on the server)
r.get('/explore/sources', authMiddleware, h(async () => (await import('../platform/explore.js')).listSources()));
r.post('/explore/query', authMiddleware, h(async req => (await import('../platform/explore.js')).query(req.body || {}, req.user)));
r.post('/explore/labels', authMiddleware, h(async req => (await import('../platform/explore.js')).labels(req.body || {}, req.user)));
r.get('/explore/event/:kind/:id', authMiddleware, h(async req => (await import('../platform/explore.js')).event(req.params.kind, req.params.id, req.user)));
r.get('/explore/compare', authMiddleware, h(async req => (await import('../platform/explore.js')).compare(String(req.query.project_id), String(req.query.a), String(req.query.b), req.user)));
// callers still on old public addresses (Monitor › Old addresses)
r.get('/monitor/legacy-callers', authMiddleware, h(async req => (await import('../platform/legacy-callers.js')).list((req as any).tenant?.slug || '')));
r.get('/monitor/overview', authMiddleware, h(async req => (await import('../platform/monitor.js')).overview(String(req.query.project_id), req.user)));
r.get('/monitor/traffic', authMiddleware, h(async req => (await import('../platform/monitor.js')).traffic(String(req.query.project_id), req.user, Number(req.query.hours) || 24)));
r.get('/monitor/decisions', authMiddleware, h(async req => (await import('../platform/monitor.js')).decisions(String(req.query.project_id), req.user, Number(req.query.hours) || 168)));
r.get('/monitor/data-health', authMiddleware, h(async req => (await import('../platform/monitor.js')).dataHealth(String(req.query.project_id), req.user)));
// decision monitoring: live decisions per topic against a baseline (hourly rollups)
const DM = () => import('../platform/decision-monitor.js');
const dmWindow = (q: any) => {
  const to = q.to ? new Date(String(q.to)) : new Date(); const from = q.from ? new Date(String(q.from)) : new Date(to.getTime() - 24 * 3600_000);
  if (isNaN(+from) || isNaN(+to) || from >= to) throw new ValidationError('from must be before to');
  const baseline = (['previous', 'custom', 'expected'].includes(String(q.baseline)) ? q.baseline : 'previous') as any;
  return { from, to, baseline, baseFrom: q.base_from ? new Date(String(q.base_from)) : undefined, baseTo: q.base_to ? new Date(String(q.base_to)) : undefined };
};
r.get('/monitor/live/topics', authMiddleware, h(async req => (await DM()).topics(String(req.query.project_id), req.user)));
r.get('/monitor/live', authMiddleware, h(async req => (await DM()).live(String(req.query.topic), dmWindow(req.query), req.user)));
r.put('/monitor/live/:topicId/settings', authMiddleware, h(async req => (await DM()).setProfile(req.params.topicId, req.body || {}, req.user)));
r.post('/monitor/live/:topicId/expected', authMiddleware, h(async req => (await DM()).takeExpected(req.params.topicId, req.body?.source === 'backtest' ? 'backtest' : 'tests', req.user)));
// what happened after the decisions, from a file or a list; the fields it can be matched by
r.get('/monitor/live/fields', authMiddleware, h(async req => (await DM()).inputFields(String(req.query.topic), req.user)));
r.post('/monitor/live/:topicId/outcomes', authMiddleware, h(async req => (await DM()).uploadOutcomes(req.params.topicId, req.body || {}, req.user)));
r.post('/monitor/live/rollup', authMiddleware, h(async () => (await DM()).rollupTick()));
r.get('/monitor/inbox', authMiddleware, h(async req => (await DM()).inbox(req.user)));
r.post('/monitor/inbox/read', authMiddleware, h(async req => (await DM()).markRead(req.user, req.body?.id)));
// alert conditions live in the integration hub: setting them up is integration work, and every change is in the audit trail
const logAlert = (a: any, user: any, action: string, meta: any = {}) => gov.audit(a.projectId, user, action, 'alert', a.id, { name: a.name, metric: a.metric, ...meta });
r.post('/alerts/decision', authMiddleware, h(async req => {
  await assertEdit((await integrationProject((req.user as any).tenant.id)).id, req.user, 'integration');
  const a = await (await DM()).addAlert(req.body || {}, req.user); await logAlert(a, req.user, 'alert.create', { threshold: a.threshold }); return a;
}));
/** A decision alert belongs to the project of the product it watches: other projects' alerts do not exist for the caller. */
async function alertTopicVisible(a: { metric: string; target: string | null }, user: any) {
  if (!String(a.metric).startsWith('decision_')) return;
  const t = a.target ? await prisma.topic.findUnique({ where: { id: a.target }, select: { projectId: true } }) : null;
  if (!t) throw new NotFoundError('Alert');
  await assertProjectAccess(t.projectId, user).catch(() => { throw new NotFoundError('Alert'); });
}
// POST …/remove as well as DELETE: the WAF in front of some environments refuses DELETE
const removeAlert = h(async req => {
  const a = await prisma.alertRule.findUnique({ where: { id: req.params.id } }); if (!a) throw new NotFoundError('Alert');
  if (!String(a.metric).startsWith('decision_')) throw new ValidationError('Built-in conditions can be turned off, not removed');
  await assertEdit(a.projectId, req.user, 'integration');
  await alertTopicVisible(a, req.user);
  await prisma.alertRule.delete({ where: { id: a.id } }); await logAlert(a, req.user, 'alert.delete'); return { ok: true };
});
r.delete('/alerts/:id', authMiddleware, removeAlert);
r.post('/alerts/:id/remove', authMiddleware, removeAlert);
r.get('/alerts', authMiddleware, h(async req => {
  // alert conditions watch API traffic and data sets, which live in the tenant's integration hub
  const hub = await integrationProject((req.user as any).tenant.id);
  const p = await assertProjectAccess(hub.id, req.user);
  const m = await import('../platform/monitor.js'); await m.ensureDefaultAlerts(p.id);
  // decision alerts watch one product (target = topic id): only those of the selected project (or of the projects the user can see)
  const ids = await projectScope(req.query.project_id as string | undefined, req.user);
  const { topics, where: ruleWhere } = await m.alertsSeen(p.id, ids, req.user);
  return { rules: await prisma.alertRule.findMany({ where: ruleWhere, orderBy: { createdAt: 'asc' } }),
    events: await prisma.alertEvent.findMany({ where: { rule: ruleWhere }, include: { rule: { select: { name: true, metric: true } } }, orderBy: { startedAt: 'desc' }, take: 100 }),
    topics };
}));
// alert events as a table: cursor, sort, filters, q, group-by; scoped like /alerts (hub + the project's products)
r.get('/alerts/events', authMiddleware, h(async req => {
  const hub = await integrationProject((req.user as any).tenant.id);
  await assertProjectAccess(hub.id, req.user);
  const ids = await projectScope(req.query.project_id as string | undefined, req.user);
  const base = { rule: (await (await import('../platform/monitor.js')).alertsSeen(hub.id, ids, req.user)).where };
  const LQ = await import('../platform/listquery.js');
  return LQ.runList<any>(prisma.alertEvent, LQ.parseList(LQ.SPECS.alerts, req.query as any, base), { include: { rule: { select: { name: true, metric: true } } } });
}));
r.put('/alerts/:id', authMiddleware, h(async req => {
  const a = await prisma.alertRule.findUnique({ where: { id: req.params.id } }); if (!a) throw new NotFoundError('Alert');
  await assertEdit(a.projectId, req.user, 'integration');
  await alertTopicVisible(a, req.user);
  const u: any = {}; for (const k of ['threshold', 'windowMin', 'enabled', 'channels', 'name']) if (req.body[k] !== undefined) u[k] = req.body[k];
  if (req.body.config?.minDecisions !== undefined && String(a.metric).startsWith('decision_')) u.config = { ...((a.config as any) || {}), minDecisions: (await DM()).leastOf(req.body.config.minDecisions) };
  const out = await prisma.alertRule.update({ where: { id: a.id }, data: u });
  await logAlert(out, req.user, 'alert.update', { changed: Object.keys(u).filter(k => JSON.stringify(u[k]) !== JSON.stringify((a as any)[k])) });
  return out;
}));
r.post('/alerts/events/:id/ack', authMiddleware, h(async req => {
  const ev = await prisma.alertEvent.findUnique({ where: { id: req.params.id }, include: { rule: { select: { projectId: true } } } });
  if (!ev || ev.rule.projectId !== (await integrationProject((req.user as any).tenant?.id || '')).id) throw new NotFoundError('Alert');
  await assertProjectAccess(ev.rule.projectId, req.user, 'write');   // "seen", not a change of the condition: anyone who works in the hub
  return prisma.alertEvent.update({ where: { id: ev.id }, data: { ackBy: req.user.email } });
}));
r.post('/alerts/evaluate', authMiddleware, h(async () => (await import('../platform/queue.js')).enqueue('alerts.evaluate', {})));

// ---- Triggers
// starting one by hand: integration people; a data flow fills data sets, so also whoever keeps the data (as in data.routes)
const mayStart = (f: { id: string; kind: any; projectId: string }, user: any) => (f.kind === 'DATA' ? assertEditAny(f.projectId, user, ['integration', 'data']) : assertEditItem('decision_flow', f.id, user));
r.get('/triggers', authMiddleware, h(async req => {
  const p = await assertProjectAccess(String(req.query.project_id), req.user);
  const flows = await onlySeen('flow', await prisma.flow.findMany({ where: { projectId: p.id, kind: { in: ['TRIGGER', 'DATA'] } }, orderBy: { name: 'asc' } }), req.user);
  return Promise.all(flows.map(async f => {
    const last = await prisma.execution.findFirst({ where: { flowId: f.id }, orderBy: { createdAt: 'desc' }, select: { status: true, createdAt: true, duration: true, error: true } });
    const job = await prisma.job.findFirst({ where: { flowId: f.id }, orderBy: { createdAt: 'desc' }, select: { state: true, createdAt: true, error: true } });
    const c: any = triggerConfig(f);
    return { id: f.id, name: f.name, slug: f.slug, kind: f.kind.toLowerCase(), status: f.status.toLowerCase(), version: f.version,
      type: f.kind === 'DATA' ? 'data_sync' : (c.type || 'manual'), cron: c.cron || null, enabled: c.enabled !== false, lastRunAt: f.lastRunAt?.toISOString() ?? null,
      last: last ? { ok: last.status === 'SUCCESS', at: last.createdAt.toISOString(), ms: last.duration, error: last.error } : job ? { ok: job.state === 'COMPLETED', at: job.createdAt.toISOString(), error: job.error } : null,
      webhookPath: c.type === 'webhook' ? `/hooks/${req.tenant!.slug}/${f.slug}` : null, topic: c.type === 'kafka' ? c.topic || null : null };
  }));
}));
r.post('/triggers/:id/run', authMiddleware, h(async req => {
  const f = await prisma.flow.findUnique({ where: { id: req.params.id } });
  if (!f) throw new NotFoundError('Trigger');
  await mayStart(f, req.user);
  const job = await enqueue('trigger.run', { flowId: f.id, reason: `manual:${req.user.email}`, payload: req.body || {} });
  await gov.audit(f.projectId, req.user, 'trigger.run', 'decision_flow', f.id, { name: f.name });
  return { queued: true, jobId: job.id };
}));
r.post('/triggers/:id/run-now', authMiddleware, h(async req => {
  const f = await prisma.flow.findUnique({ where: { id: req.params.id } });
  if (!f) throw new NotFoundError('Trigger');
  await mayStart(f, req.user);
  await gov.audit(f.projectId, req.user, 'trigger.run', 'decision_flow', f.id, { name: f.name });
  return runTrigger(f.id, `manual:${req.user.email}`, req.body || {});
}));

export default r;
