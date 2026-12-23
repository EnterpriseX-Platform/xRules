// Studio API for event triggers (Integration › Triggers) and the audit evidence pack (Approval › Evidence pack).
import { Router } from 'express';
import { authMiddleware } from '../middleware/auth.js';
import { assertEdit, assertEditItem, assertProjectAccess } from '../services/_access.js';
import { assertViewItem } from '../services/view.js';
import { NotFoundError, ValidationError } from '../utils/errors.js';
import { prisma } from '../config/database.js';

const r = Router();
const h = (fn: (req: any) => Promise<any>, status = 200) => async (req: any, res: any, next: any) => { try { res.status(status).json({ success: true, data: await fn(req) }); } catch (e) { next(e); } };
const EV = () => import('../platform/events.js');
const EVI = () => import('../platform/evidence.js');

async function eventFlow(req: any, write = false) {
  const x = await (await EV()).loadEventFlow(req.params.id);
  if (!x || x.flow.kind !== 'TRIGGER') throw new NotFoundError('Trigger');
  await (write ? assertEditItem('decision_flow', x.flow.id, req.user) : assertProjectAccess(x.flow.projectId, req.user).then(() => assertViewItem('flow', x.flow.id, req.user)));
  // it writes to a real topic: people in no team need the integration role too, an editor of the project is not enough
  if (write) await (await import('../services/access.service.js')).assertCan(req.user, 'integration', 'edit', { projectId: x.flow.projectId, resourceType: 'decision_flow', resourceId: x.flow.id });
  if (x.cfg.type !== 'kafka') throw new ValidationError('This trigger does not start on events');
  // stats and peeks read the approved (published) settings when there are any
  const v = await prisma.flowVersion.findFirst({ where: { flowId: x.flow.id, status: 'PUBLISHED' }, orderBy: { version: 'desc' } });
  if (v) { const { triggerConfig } = await import('../platform/triggers.js'); const live = triggerConfig({ ...x.flow, graph: v.graph }) as any; if (live.type === 'kafka') x.cfg = live; }
  return x;
}

// ---- event triggers
r.get('/events/:id/stats', authMiddleware, h(async req => { const x = await eventFlow(req); return (await EV()).stats(x.flow, x.cfg); }));
r.get('/events/:id/peek', authMiddleware, h(async req => {
  const x = await eventFlow(req);
  const which = (['input', 'output', 'dlq'].includes(String(req.query.topic)) ? String(req.query.topic) : 'output') as any;
  return (await EV()).peek(x.flow, x.cfg, which, Math.min(100, Number(req.query.limit) || 20));
}));
r.post('/events/:id/send', authMiddleware, h(async req => {
  const x = await eventFlow(req, true);
  const ev = await EV();
  const events = Array.isArray(req.body?.events) ? req.body.events : ev.sampleEvents(req.body?.kind === 'card_transaction' ? 'card_transaction' : 'payment_missed', Math.max(1, Math.min(20000, Number(req.body?.count) || 100)));
  if (req.body?.duplicates) events.push(...events.slice(0, Math.min(events.length, Number(req.body.duplicates))));
  return ev.publish(x.flow, x.cfg, events);
}));
r.post('/kafka/test', authMiddleware, h(async req => {
  const p = await assertEdit(String(req.body?.projectId), req.user, 'integration');   // it signs in to the other system with the stored password
  return (await EV()).testConnection(p.id, String(req.body?.connection || ''));
}));

// ---- evidence pack
const period = (q: any) => {
  const from = new Date(String(q.from || '')); const to = new Date(String(q.to || ''));
  if (isNaN(from.getTime()) || isNaN(to.getTime())) throw new ValidationError('from and to dates are needed');
  if (String(q.to).length <= 10) to.setHours(23, 59, 59, 999);
  return { from, to };
};
async function auditor(req: any) {
  const p = await assertProjectAccess(String(req.query.project_id), req.user);
  const { assertCan } = await import('../services/access.service.js'); await assertCan(req.user, 'audit', 'view', { projectId: p.id });
  return p;
}
r.get('/evidence', authMiddleware, h(async req => { const p = await auditor(req); return (await EVI()).collect(p.id, period(req.query)); }));
r.get('/evidence/export', authMiddleware, async (req: any, res, next) => {
  try {
    const p = await auditor(req); const ev = await EVI();
    const pack = await ev.collect(p.id, period(req.query));
    const fmt = req.query.format === 'xlsx' ? 'xlsx' : 'pdf';
    const name = `evidence-pack-${p.slug}-${pack.period.from.slice(0, 10)}_${pack.period.to.slice(0, 10)}.${fmt}`;
    const buf = fmt === 'xlsx' ? await ev.toXlsx(pack) : ev.toPdf(pack);
    await ev.noteExport(p.id, req.user, fmt, pack);
    res.setHeader('Content-Type', fmt === 'xlsx' ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    res.send(buf);
  } catch (e) { next(e); }
});
r.get('/evidence/models/:kind/:id', authMiddleware, async (req: any, res, next) => {
  try {
    const p = await auditor(req); const ev = await EVI();
    const rep = await ev.validationReport(p.id, req.params.kind, req.params.id, period(req.query));
    if (!req.query.format) return res.json({ success: true, data: rep });
    const fmt = req.query.format === 'xlsx' ? 'xlsx' : 'pdf';
    const buf = fmt === 'xlsx' ? await ev.validationXlsx(rep) : ev.validationPdf(rep);
    res.setHeader('Content-Type', fmt === 'xlsx' ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="model-validation-${rep.slug}.${fmt}"`);
    res.send(buf);
  } catch (e) { next(e); }
});

export default r;
