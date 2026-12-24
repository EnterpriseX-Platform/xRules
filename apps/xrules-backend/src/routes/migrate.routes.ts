// Migration from other engines (importers, mapping report, rerun-and-compare, DMN export) and the template gallery.
import { Router } from 'express';
import { authMiddleware } from '../middleware/auth.js';

const r = Router();
const h = (fn: (req: any) => Promise<any>, status = 200) => async (req: any, res: any, next: any) => { try { res.status(status).json({ success: true, data: await fn(req) }); } catch (e) { next(e); } };
const M = () => import('../platform/migrate/index.js');
const R = () => import('../platform/migrate/report.js');
const G = () => import('../platform/migrate/gallery.js');
r.use(authMiddleware);

r.get('/importers', h(async () => (await M()).importers()));
r.post('/preview', h(async req => (await M()).preview(req.body || {}, req.user, req.tenant)));
r.post('/pairs', h(async req => (await import('../platform/migrate/pairing.js')).pairs(req.body || {}, req.user)));
r.post('/import', h(async req => (await M()).importFile(req.body || {}, req.user, req.tenant), 201));
r.get('/projects/:projectId', h(async req => (await M()).projectMigration(req.params.projectId, req.user)));
r.post('/topics/:topicId/compare', h(async req => (await M()).compare(req.params.topicId, req.body || {}, req.user)));
r.get('/topics/:topicId/compare', h(async req => (await M()).lastCompare(req.params.topicId, req.user)));
r.post('/topics/:topicId/signoff', h(async req => (await R()).signOff(req.params.topicId, req.body || {}, req.user), 201));
r.get('/topics/:topicId/report.xlsx', async (req: any, res, next) => { try { const x = await (await R()).reportWorkbook(req.params.topicId, req.user); res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').setHeader('Content-Disposition', `attachment; filename="${x.name.replace(/[^\w.-]+/g, '_')}_conversion.xlsx"`); res.send(x.file); } catch (e) { next(e); } });
r.get('/topics/:topicId/dmn', async (req: any, res, next) => { try { const x = await (await M()).exportTopicDmn(req.params.topicId, req.user); res.type('application/xml').setHeader('Content-Disposition', `attachment; filename="${x.name.replace(/[^\w.-]+/g, '_')}.dmn"`); res.send(x.xml); } catch (e) { next(e); } });
r.get('/topics/:topicId/dmn-text', h(async req => (await M()).exportTopicDmn(req.params.topicId, req.user)));
r.get('/ai', h(async req => (await M()).aiStatus(req.tenant?.id || null)));
r.post('/ai/suggest', h(async req => (await M()).aiSuggest({ ...(req.body || {}), workspaceId: req.tenant?.id || null })));
r.get('/templates', h(async () => (await G()).list()));
r.post('/templates/:key/create', h(async req => (await G()).create(req.params.key, req.body || {}, req.user, req.tenant), 201));

export default r;
