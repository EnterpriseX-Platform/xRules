import { Router, Request, Response, NextFunction } from 'express';
import * as svc from '../services/flows.service.js';
import { prisma } from '../config/database.js';
import { authMiddleware } from '../middleware/auth.js';
import { assertProjectAccess } from '../services/_access.js';
import { wantsNames } from '../services/view.js';
import type { TraceStep } from '../services/flow-runtime.service.js';

const r = Router();

r.get('/', authMiddleware, async (req, res, next) => {
  try {
    const projectId = req.query.project_id as string;
    if (!projectId) { res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'project_id required' } }); return; }
    const { listAcross } = await import('../platform/scope.js');
    res.json({ success: true, data: await listAcross(projectId, req.user!, id => svc.listFlows(id, req.user!, req.query.status as string, req.query.kind as string, wantsNames(req.query))) });
  } catch (e) { next(e); }
});

r.get('/:id/uses', authMiddleware, async (req, res, next) => {
  try { const { flowUses } = await import('../platform/scope.js'); res.json({ success: true, data: await flowUses(req.params.id, req.user!) }); } catch (e) { next(e); }
});
r.get('/:id/used-by', authMiddleware, async (req, res, next) => {
  try { const { usedBy } = await import('../platform/scope.js'); res.json({ success: true, data: await usedBy('flow', req.params.id, req.user!) }); } catch (e) { next(e); }
});

// what was published, newest first: an approval shows the live steps beside the new ones
r.get('/:id/versions', authMiddleware, async (req, res, next) => {
  try {
    const f = await svc.getFlow(req.params.id, req.user!);
    res.json({ success: true, data: await prisma.flowVersion.findMany({ where: { flowId: f.id }, orderBy: { version: 'desc' }, select: { version: true, status: true, graph: true, message: true, createdAt: true } }) });
  } catch (e) { next(e); }
});

r.get('/:id', authMiddleware, async (req, res, next) => {
  try { res.json({ success: true, data: await svc.getFlow(req.params.id, req.user!) }); } catch (e) { next(e); }
});

r.post('/', authMiddleware, async (req, res, next) => {
  try { res.status(201).json({ success: true, data: await svc.createFlow(req.body, req.user!) }); } catch (e) { next(e); }
});

r.put('/:id', authMiddleware, async (req, res, next) => {
  try { res.json({ success: true, data: await svc.updateFlow(req.params.id, req.body, req.user!) }); } catch (e) { next(e); }
});

r.delete('/:id', authMiddleware, async (req, res, next) => {
  try { const out = await svc.deleteFlow(req.params.id, req.user!); res.json({ success: true, data: out }); } catch (e) { next(e); }
});

r.post('/:id/restore', authMiddleware, async (req, res, next) => {
  try { const { restoreFlow } = await import('../services/flows.service.js'); res.json({ success: true, data: await restoreFlow(req.params.id, req.body?.was || {}, req.user!) }); } catch (e) { next(e); }
});
r.post('/:id/archive', authMiddleware, async (req, res, next) => {
  try { const { archiveFlow } = await import('../services/flows.service.js'); res.json({ success: true, data: await archiveFlow(req.params.id, req.user!) }); } catch (e) { next(e); }
});

r.post('/:id/publish', authMiddleware, async (req, res, next) => {
  try { res.json({ success: true, data: await svc.publishFlow(req.params.id, req.body?.message, req.user!) }); } catch (e) { next(e); }
});

// Try the flow as it is on screen (draft graph from the body, or the saved one) without publishing or an API key.
r.post('/:id/run', authMiddleware, async (req, res, next) => {
  try {
    const flow = await svc.getFlow(req.params.id, req.user!);
    // the way it is served, on the working copies: names are looked up from the flow's own project, sub-flows run, a circle ends.
    // The graph comes from the screen: what it names in another project must be open to the person who tries it (callsFrom)
    const { callsFrom } = await import('../platform/runner.js'); const { runFlow } = await import('../services/flow-runtime.service.js');
    const { enterCall } = await import('../platform/call-chain.js'); const { inMode } = await import('../platform/served.js');
    const { countedCalls, counting, noCalls } = await import('../platform/outside-calls.js'); const sums = noCalls();
    // a call that signs in with a connection of the project: the ones that were saved, or by somebody who may write them
    const signed = (g: any) => (Array.isArray(g?.nodes) ? g.nodes : []).filter((n: any) => String(n?.type || n?.data?.kind || '').toLowerCase() === 'http' && n.data?.connection)
      .map((n: any) => JSON.stringify([n.data.connection, n.data.method || 'GET', n.data.url ?? null, n.data.body ?? null, n.data.headers ?? null]));
    if (req.body?.graph) { const saved = new Set(signed(flow.graph)); if (signed(req.body.graph).some((x: string) => !saved.has(x))) await assertProjectAccess(flow.projectId, req.user!, 'write'); }
    const run = { projectId: flow.projectId, userId: req.user!.userId };
    const trace: TraceStep[] = []; const { solve, callFlow } = callsFrom(run, trace); const t0 = Date.now();
    const done = await enterCall({ kind: 'flow', id: flow.id, name: flow.name }, () => inMode('draft', () => counting(sums, () => runFlow(req.body?.graph || flow.graph, req.body?.input ?? {}, solve, { ...run, trace, callFlow }))))
      .then(output => ({ output }), (e: any) => ({ error: e?.message || String(e) }));
    const duration_ms = Date.now() - t0; const calls = await countedCalls(sums, flow.projectId);
    res.json({ success: true, data: { ...done, trace, duration_ms, ...(calls && { calls }) } });
  } catch (e) { next(e); }
});

export default r;
