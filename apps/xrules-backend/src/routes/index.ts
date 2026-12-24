import adminRoutes from './admin.routes.js';
import { Router } from 'express';
import authRoutes from './auth.routes.js';
import projectsRoutes from './projects.routes.js';
import rulesRoutes from './rules.routes.js';
import flowsRoutes from './flows.routes.js';
import executeRoutes from './execute.routes.js';
import executionsRoutes from './executions.routes.js';
import workspacesRoutes from './workspaces.routes.js';
import modelsRoutes from './models.routes.js';
import analyticsRoutes from './analytics.routes.js';
import dashboardRoutes from './dashboard.routes.js';
import apikeysRoutes from './apikeys.routes.js';
import dataRoutes from './data.routes.js';
import platformRoutes from './platform.routes.js';
import { productionReadOnly } from '../modules/index.js';
import gatewayRoutes from './gateway.routes.js';
import publicTenantRoutes from './publicTenant.routes.js';
import { legacyHeaders } from '../platform/legacy-callers.js';
import publicExecuteRoutes from './publicExecute.routes.js';
import publicReadRoutes from './publicRead.routes.js';
import testcasesRoutes from './testcases.routes.js';
import testsuitesRoutes from './testsuites.routes.js';
import datasetsRoutes from './datasets.routes.js';
import scenariosRoutes from './scenarios.routes.js';
import connectionsRoutes from './connections.routes.js';
import releasesRoutes from './releases.routes.js';
import environmentsRoutes from './environments.routes.js';
import simulationsRoutes from './simulations.routes.js';
import optimiseRoutes from './optimise.routes.js';
import openapiRoutes from './openapi.routes.js';
import usersRoutes from './users.routes.js';
import foldersRoutes from './folders.routes.js';
import jobsRoutes from './jobs.routes.js';
import toolsRoutes from './tools.routes.js';
import compareRoutes from './compare.routes.js';
import biRoutes from './bi.routes.js';
import webhooksRoutes from './webhooks.routes.js';
import assistantRoutes from './assistant.routes.js';
import eventsRoutes from './events.routes.js';
import tenantRoutes from './tenant.routes.js';
import migrateRoutes from './migrate.routes.js';
import { shadowPublic, shadowRoutes } from './shadow.routes.js';
import decisionCopiesRoutes from './decision-copies.routes.js';
import { tenantGuard } from '../middleware/tenant.js';
import { experimentsRoutes, decideRoutes } from './experiments.routes.js';
import { adaptiveRoutes, adaptivePublic } from './adaptive.routes.js';

import journeyRoutes from './journey.routes.js';
import { studio as gateStudioRoutes, pub as gatePublicRoutes } from './gate.routes.js';
import limitsRoutes from './limits.routes.js';
import segmentsRoutes from './segments.routes.js';
const router = Router();

// Auth
router.use('/auth', authRoutes);
router.use('/admin', adminRoutes);
router.use('/auth', usersRoutes);

// Public API (Solver / API key)
// public API: /api/{tenant}/... (old addresses keep answering with Deprecation/Sunset/Link)
router.use(legacyHeaders);
router.use('/api', publicTenantRoutes);
router.use('/api/v1', publicExecuteRoutes);
router.use('/api/v1', publicReadRoutes);
router.use('/api/v1', openapiRoutes);
router.use('/api/v1', decideRoutes);
router.use('/api/v1', shadowPublic);
router.use('/api/v1', adaptivePublic);
router.use('/api/v1', gatePublicRoutes);
router.use('/api', gatewayRoutes);

// Internal admin/UI — every request below is tenant-scoped (see middleware/tenant.ts)
router.use(tenantGuard);
router.use(productionReadOnly);
router.use('/tenant', tenantRoutes);
router.use('/dashboard', dashboardRoutes);
router.use('/api-keys', apikeysRoutes);
router.use('/projects', projectsRoutes);
router.use('/migrate', migrateRoutes);
router.use('/shadow', shadowRoutes);
router.use('/platform/explore/decisions', decisionCopiesRoutes);
router.use('/platform/segments', segmentsRoutes);
router.use('/rules', rulesRoutes);
router.use('/rules', testcasesRoutes);
router.use('/flows', flowsRoutes);
router.use('/execute', executeRoutes);
router.use('/executions', executionsRoutes);
router.use('/workspaces', workspacesRoutes);
router.use('/workspaces', usersRoutes);
router.use('/models', modelsRoutes);
router.use('/analytics', analyticsRoutes);

// v2 entities
router.use('/folders', foldersRoutes);
router.use('/test-suites', testsuitesRoutes);
router.use('/datasets', datasetsRoutes);
router.use('/scenarios', scenariosRoutes);
router.use('/connections', connectionsRoutes);
router.use('/data', dataRoutes);
router.use('/platform', gateStudioRoutes);
router.use('/platform', journeyRoutes);
router.use('/platform', platformRoutes);
router.use('/platform', eventsRoutes);
router.use('/experiments', experimentsRoutes);
router.use('/adaptive', adaptiveRoutes);
router.get('/ready', async (_req, res) => {
  try { const { prisma } = await import('../config/database.js'); await prisma.$queryRawUnsafe('SELECT 1'); res.json({ ready: true }); }
  catch (e: any) { console.error('[ready]', e?.message || e); res.status(503).json({ ready: false }); }
});
// For monitoring inside the cluster, which calls the pod itself. What comes through an ingress carries the headers a proxy adds: to the outside this address does not exist.
router.get('/metrics', async (req, res, next) => {
  if (req.headers['x-forwarded-for'] || req.headers['x-forwarded-host']) { res.status(404).json({ error: 'not found' }); return; }
  try { const { metricsText } = await import('../platform/monitor.js'); res.type('text/plain').send(await metricsText()); } catch (e) { next(e); }
});
router.post('/hooks/:slug', async (req, res, next) => {
  try {
    const { webhook } = await import('../platform/triggers.js');
    const r = await webhook(req.params.slug, req.headers['x-hook-token'] as string | undefined, req.body);
    res.status(r.status).json(r.status === 202 ? { accepted: true, jobId: (r as any).jobId } : { error: r.status === 404 ? 'not found' : 'invalid token' });
  } catch (e) { next(e); }
});
router.use('/releases', releasesRoutes);
router.use('/environments', environmentsRoutes);
router.use('/simulations', simulationsRoutes);
router.use('/optimisations', optimiseRoutes);
router.use('/limits', limitsRoutes);

// Phase 4-5 features
router.use('/jobs', jobsRoutes);
router.use('/tools', toolsRoutes);
router.use('/', compareRoutes); // /rules/:id/compare
router.use('/bi', biRoutes);    // /bi/audit/v2
router.use('/webhooks', webhooksRoutes);
router.use('/assistant', assistantRoutes);

export default router;
