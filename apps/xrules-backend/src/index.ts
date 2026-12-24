import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import { env } from './config/env.js';
import { reportSecrets } from './config/secrets.js';
import routes from './routes/index.js';
import { errorHandler } from './middleware/errorHandler.js';
import { startScheduler } from './data/dataflow.service.js';
import { startWorkers, stopWorkers } from './platform/queue.js';
import { stopCleaner } from './platform/retention.js';
import { startTriggerScheduler } from './platform/triggers.js';
import { PROGRAM_VERSION } from './utils/version.js';
import { closePools } from './data/pool.js';
import { settleDeliveries, stopDeliveries } from './platform/webhook-deliveries.js';
import './platform/bulk.js';
import './platform/simulation.js';
import './platform/dashboards.js';
import './platform/ml.js';                 // registers the ml.train queue handler

// JSON has no BigInt: raw SQL counts (count(*)) come back as BigInt
(BigInt.prototype as any).toJSON = function () { return Number(this); };

if (reportSecrets()) process.exit(1);

const app = express();

// Middleware
app.use(helmet());
app.use(cors({ origin: true, credentials: true }));
app.use(morgan('dev'));
app.use(express.json({ limit: '10mb' }));
// Clients behind firewalls that refuse PUT/PATCH/DELETE send POST + X-HTTP-Method-Override (Studio always does).
app.use((req, _res, next) => {
  const o = String(req.headers['x-http-method-override'] || '').toUpperCase();
  if (req.method === 'POST' && (o === 'PUT' || o === 'PATCH' || o === 'DELETE')) req.method = o;
  next();
});

// Request context: who is really acting (act-as) and which checks testing mode skipped — read by audit writes
app.use(async (req, _res, next) => {
  const { requestCtx } = await import('./services/testmode.service.js');
  let actor: any;
  const h = req.headers.authorization;
  if (h?.startsWith('Bearer ')) {
    try { actor = ((await import('jsonwebtoken')).default.verify(h.slice(7), env.jwtSecret) as any).actor; } catch { /* route answers 401 */ }
  }
  requestCtx.run({ actor }, () => next());
});

// Health check
app.get('/health', (_req, res) => {
  if ((app.get('draining') as (() => boolean) | undefined)?.()) { res.status(503).json({ status: 'draining', service: 'xrules-backend', version: PROGRAM_VERSION }); return; }
  res.json({ status: 'ok', service: 'xrules-backend', version: PROGRAM_VERSION, timestamp: new Date().toISOString() });
});

// Webhook triggers: the address says which organization (POST /hooks/{slug} alone stays in the routes for earlier callers)
app.post('/hooks/:organization/:slug', async (req, res, next) => {
  try {
    const { webhook } = await import('./platform/triggers.js');
    const r = await webhook(req.params.slug, req.header('x-hook-token'), req.body, req.params.organization);
    const said: Record<number, string> = { 401: 'invalid token', 404: 'not found', 409: 'two triggers of this organization have this address and secret' };
    res.status(r.status).json(r.status === 202 ? { accepted: true, jobId: (r as any).jobId } : { error: said[r.status] });
  } catch (e) { next(e); }
});

// API routes
app.use('/', routes);

// Error handler
app.use(errorHandler);

// Start server
// First admin: created once from ADMIN_EMAIL / ADMIN_PASSWORD when that email has no account yet
async function ensureAdmin() {
  const email = process.env.ADMIN_EMAIL?.trim(); const password = process.env.ADMIN_PASSWORD;
  if (!email || !password) return;
  const { prisma } = await import('./config/database.js');
  const found = await prisma.user.findUnique({ where: { email } });
  if (found) { if (!found.isSystemAdmin) await prisma.user.update({ where: { email }, data: { isSystemAdmin: true } }); return; }
  const { signup } = await import('./services/users.service.js');
  await signup({ email, password, name: 'Admin', workspaceName: process.env.ADMIN_WORKSPACE || 'xRules' } as any, { bypassSwitch: true });
  await prisma.user.update({ where: { email }, data: { isSystemAdmin: true } });
  console.log(`Admin account created: ${email}`);
}
ensureAdmin().catch(e => console.error('Admin bootstrap failed:', e.message));
// Schedules and queue workers run in one copy only: with several API replicas the copy holding the
// "background" lease (system_settings, renewed every 30 s, taken over 90 s after its holder stops) runs them.
// XRULES_BACKGROUND=off: serve the API only (debug copies, read replicas).
let backgroundStarted = false;
function startBackground() {
  if (backgroundStarted) return; backgroundStarted = true;
  import('./platform/ops.js').then(m => m.startLiveParamScheduler()).catch(() => {});
  import('./platform/units.js').then(m => m.startWatcher()).catch(() => {});
  startScheduler(); startWorkers(); import('./platform/explore.js').then(m => m.startLokiShipper()).catch(() => {});
  startTriggerScheduler();
  import('./platform/events.js').then(m => m.startEventConsumers()).catch(() => {});
  import('./platform/shadow.js').then(m => m.startCleaner()).catch(() => {});
  import('./platform/retention.js').then(m => m.startCleaner()).catch(() => {});
  import('./platform/kept-values.js').then(m => m.startCleaner()).catch(() => {});
  import('./platform/webhook-deliveries.js').then(m => m.startDeliveries()).catch(() => {});
  console.log('[xrules-backend] Background schedules and workers started in this copy');
}
let draining = false;
const ME = `${process.env.HOSTNAME || 'local'}:${process.pid}`;
async function holdLease() {
  if (draining) return;
  const { prisma } = await import("./config/database.js");
  const rows = await prisma.$queryRawUnsafe<any[]>(`
    INSERT INTO system_settings (key, value, "updatedAt") VALUES ('background-lease', jsonb_build_object('holder', $1::text, 'until', (now() + interval '90 seconds')::text), now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, "updatedAt" = now()
    WHERE (system_settings.value->>'until')::timestamptz < now() OR system_settings.value->>'holder' = $1::text
    RETURNING key`, ME);
  if (rows.length) startBackground();
}

const server = app.listen(env.port, () => {
  if (process.env.XRULES_BACKGROUND !== 'off') {
    holdLease().catch(e => { console.error('[xrules-backend] background lease', e?.message || e); startBackground(); });
    setInterval(() => holdLease().catch(() => {}), 30_000).unref();
  }
  if (process.env.XRULES_BACKGROUND !== 'off') setTimeout(async () => (await import('./services/expression-check.js')).report().catch(e => console.error('[expressions]', e?.message || e)), 15_000).unref();
  console.log(`[xrules-backend] Running on http://localhost:${env.port}`);
  console.log(`[xrules-backend] Engine Hub: ${env.engineHubUrl}`);
  console.log(`[xrules-backend] Environment: ${env.nodeEnv}`);
});

/** Hand the background work over at once instead of after the lease runs out. */
async function releaseLease() {
  const { prisma } = await import('./config/database.js');
  await prisma.$executeRawUnsafe(`UPDATE system_settings SET value = jsonb_set(value, '{until}', to_jsonb(now()::text)) WHERE key = 'background-lease' AND value->>'holder' = $1::text`, ME);
}

// Rollouts: on SIGTERM keep answering while the pod is taken out of the Service (health says 503), then let
// in-flight requests finish before exiting. Without this a rollout cut requests off and the ingress answered 502.
app.set('draining', () => draining);
process.once('SIGTERM', () => {
  draining = true;
  stopWorkers(); stopCleaner(); stopDeliveries(); import('./platform/units.js').then(m => m.stopWatcher()).catch(() => {}); releaseLease().catch(() => {});
  console.log('[xrules-backend] SIGTERM: draining');
  setTimeout(() => { server.close(async () => { await settleDeliveries().catch(() => {}); await closePools(); process.exit(0); }); setTimeout(() => process.exit(0), 20_000).unref(); }, Number(process.env.DRAIN_MS || 12_000)).unref();
});

export default app;
