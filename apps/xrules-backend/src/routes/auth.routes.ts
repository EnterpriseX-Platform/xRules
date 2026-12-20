import { Router, Request, Response, NextFunction } from 'express';
import * as authService from '../services/auth.service.js';
import { authMiddleware } from '../middleware/auth.js';

const router = Router();

router.post('/login', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) {
      res.status(400).json({
        success: false,
        error: { code: 'INVALID_INPUT', message: 'Email and password are required' },
      });
      return;
    }
    const result = await authService.login(email, password);
    res.json({ success: true, data: result });
  } catch (err) { next(err); }
});

router.get('/signup-open', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const { getSettings } = await import('../services/admin.service.js');
    res.json({ success: true, data: { open: (await getSettings()).allowSignup !== false } });
  } catch (err) { next(err); }
});

router.get('/me', authMiddleware, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await authService.getMe(req.user!.userId);
    res.json({ success: true, data: { ...result, actor: (req.user as any).actor || null } });
  } catch (err) { next(err); }
});

router.post('/refresh', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { refresh_token } = req.body;
    if (!refresh_token) {
      res.status(400).json({
        success: false,
        error: { code: 'INVALID_INPUT', message: 'Refresh token is required' },
      });
      return;
    }
    const result = await authService.refreshAccessToken(refresh_token);
    res.json({ success: true, data: result });
  } catch (err) { next(err); }
});

// ---- Act as (switch user for testing; non-PROD, tenant setting, admins only)
const AS = () => import('../services/actas.service.js');
const tenantOf = (req: Request) => (req.headers['x-tenant'] as string) || (req.body?.tenant as string) || undefined;
router.get('/act-as/users', authMiddleware, async (req, res, next) => {
  try { res.json({ success: true, data: await (await AS()).users(req.user!, tenantOf(req)) }); } catch (err) { next(err); }
});
router.post('/act-as', authMiddleware, async (req, res, next) => {
  try { res.json({ success: true, data: await (await AS()).start(req.user!, String(req.body?.userId || ''), tenantOf(req)) }); } catch (err) { next(err); }
});
router.post('/act-as/return', authMiddleware, async (req, res, next) => {
  try { res.json({ success: true, data: await (await AS()).back(req.user!, tenantOf(req)) }); } catch (err) { next(err); }
});

// ---- Where does this e-mail sign in? (the root page's e-mail step; one user = one tenant)
// Answers only a sign-in address: /{tenant}/idp, /admin/idp for platform operators, or null (same answer for unknown,
// disabled and suspended, so tenants are not revealed for e-mails that have none).
router.get('/where', async (req, res, next) => {
  try {
    const { prisma } = await import('../config/database.js');
    const email = String(req.query.email || '').trim().toLowerCase();
    const u = email ? await prisma.user.findUnique({ where: { email }, select: { disabled: true, isSystemAdmin: true, workspaces: { select: { workspace: { select: { slug: true, suspended: true } } }, orderBy: { createdAt: 'asc' } } } as any }).catch(() => null) as any : null;
    const ws = u && !u.disabled ? (u.workspaces || []).map((m: any) => m.workspace).find((w: any) => !w.suspended) : null;
    const signIn = ws ? `/${ws.slug}/idp` : u && !u.disabled && u.isSystemAdmin ? '/admin/idp' : null;
    res.setHeader('Cache-Control', 'no-store');
    res.json({ success: true, data: { signIn } });
  } catch (err) { next(err); }
});

// ---- Single sign-on (OpenID Connect; Settings › Identity provider)
const SSO = () => import('../services/sso.service.js');
router.get('/sso', async (_req, res, next) => {
  try { res.json({ success: true, data: await (await SSO()).publicInfo() }); } catch (err) { next(err); }
});
router.get('/sso/start', async (req, res, next) => {
  try {
    const r = await (await SSO()).start(String(req.query.next || ''), String(req.query.login_hint || ''), req.query.tenant ? String(req.query.tenant) : undefined);
    res.setHeader('Set-Cookie', r.cookie); res.setHeader('Cache-Control', 'no-store'); res.redirect(303, r.url);
  } catch { res.setHeader('Cache-Control', 'no-store'); res.redirect(303, `${(await SSO()).addresses().studio}/login?sso=unavailable`); }
});
// Sign out of the IdP too (its end-session page), then back to the Studio's /login
router.get('/sso/logout', async (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try { res.redirect(303, await (await SSO()).logoutUrl()); } catch { res.redirect(303, `${(await SSO()).addresses().studio}/login`); }
});
router.get('/sso/callback', async (req, res) => {
  const sso = await SSO(); const { studio } = sso.addresses();
  res.setHeader('Set-Cookie', sso.clearCookie()); res.setHeader('Cache-Control', 'no-store');
  try {
    const r: any = await sso.callback(req.query as any, req.headers.cookie);
    if (r.error) { res.redirect(303, `${studio}/login?sso=${encodeURIComponent(r.error)}`); return; }
    res.redirect(303, `${studio}/login/sso#ticket=${encodeURIComponent(r.ticket)}${r.next ? `&next=${encodeURIComponent(r.next)}` : ''}`);
  } catch { res.redirect(303, `${studio}/login?sso=failed`); }
});
router.post('/sso/exchange', async (req, res, next) => {
  try { res.json({ success: true, data: await (await SSO()).exchange(String(req.body?.ticket || '')) }); } catch (err) { next(err); }
});
router.get('/sso/settings', authMiddleware, async (req, res, next) => {
  try {
    const { prisma } = await import('../config/database.js');
    const me = await prisma.user.findUnique({ where: { id: req.user!.userId }, select: { isSystemAdmin: true } });
    res.json({ success: true, data: { ...(await (await SSO()).view()), canEdit: !!me?.isSystemAdmin } });
  } catch (err) { next(err); }
});
// Test sign-in: can this server reach the identity provider and read its OpenID configuration?
router.post('/sso/test', authMiddleware, async (req, res, next) => {
  try {
    const c = await (await SSO()).config();
    if (!c?.issuer) { res.json({ success: true, data: { ok: false, message: 'No identity provider is set up', localLogin: true } }); return; }
    const url = `${c.issuer.replace(/\/$/, '')}/.well-known/openid-configuration`;
    const ac = new AbortController(); const t = setTimeout(() => ac.abort(), 8000);
    try {
      const r = await fetch(url, { signal: ac.signal }); const j: any = await r.json().catch(() => null);
      res.json({ success: true, data: { ok: r.ok && !!j?.authorization_endpoint, message: r.ok && j?.authorization_endpoint ? `Reached ${new URL(url).host}: sign-in page and token service found` : `The identity provider answered ${r.status}`, enabled: c.enabled, localLogin: true } });
    } catch (e: any) {
      res.json({ success: true, data: { ok: false, message: e?.name === 'AbortError' ? 'The identity provider did not answer within 8 seconds' : `Unreachable since ${new Date().toLocaleTimeString()}: cannot connect to ${new URL(url).host}`, enabled: c.enabled, localLogin: true } });
    } finally { clearTimeout(t); }
  } catch (err) { next(err); }
});
router.put('/sso/settings', authMiddleware, async (req, res, next) => {
  try {
    if ((req.user as any).actor) { res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'Return to your own account first' } }); return; }
    await (await import('../services/admin.service.js')).assertSystemAdmin(req.user!.userId);
    res.json({ success: true, data: await (await SSO()).save(req.body || {}, req.user!.userId, String(req.user!.email || '')) });
  } catch (err) { next(err); }
});


// ---- Sign-in connector per organization (portal sign-in through a gateway; Platform › Organization › Sign-in connector)
const CN = () => import('../services/connector.service.js');
router.get('/connector', async (req, res, next) => {
  try { res.setHeader('Cache-Control', 'no-store'); res.json({ success: true, data: await (await CN()).publicInfo(req.query.tenant ? String(req.query.tenant) : undefined) }); } catch (err) { next(err); }
});
router.get('/connector/:tenant/start', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const tenant = String(req.params.tenant || '').toLowerCase();
  const base = (await SSO()).addresses();
  const { studio, api } = await (await CN()).addressesFor(tenant, { studio: base.studio, api: base.redirectUri.replace(/\/auth\/sso\/callback$/, '') });
  const nx = String(req.query.next || ''); const safeNext = /^\/(?!\/)[^\s]*$/.test(nx) ? nx : '';
  try {
    const r: any = await (await CN()).signIn(tenant, req.headers as any);
    if (r.error === 'no_portal_session' && r.portalLoginUrl && req.query.retry !== '1') {
      const self = `${api}/auth/connector/${encodeURIComponent(tenant)}/start?retry=1${safeNext ? `&next=${encodeURIComponent(safeNext)}` : ''}`;
      res.redirect(303, String(r.portalLoginUrl).replace('{return}', encodeURIComponent(self))); return;
    }
    if (r.error) { res.redirect(303, `${studio}/${tenant}/login?sso=${encodeURIComponent(r.error)}`); return; }
    res.redirect(303, `${studio}/login/sso#ticket=${encodeURIComponent(r.ticket)}${safeNext ? `&next=${encodeURIComponent(safeNext)}` : ''}`);
  } catch { res.redirect(303, `${studio}/${tenant}/login?sso=failed`); }
});
router.get('/connector/:tenant/settings', authMiddleware, async (req, res, next) => {
  try {
    await (await import('../services/admin.service.js')).assertSystemAdmin(req.user!.userId);
    const cn = await CN(); const c = await cn.get(String(req.params.tenant));
    res.json({ success: true, data: { saved: !!c, settings: c || cn.normalize({}), loginStart: `${(await cn.addressesFor(String(req.params.tenant), { studio: '', api: (await SSO()).addresses().redirectUri.replace(/\/auth\/sso\/callback$/, '') })).api}/auth/connector/${req.params.tenant}/start` } });
  } catch (err) { next(err); }
});
router.put('/connector/:tenant/settings', authMiddleware, async (req, res, next) => {
  try {
    if ((req.user as any).actor) { res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'Return to your own account first' } }); return; }
    await (await import('../services/admin.service.js')).assertSystemAdmin(req.user!.userId);
    res.json({ success: true, data: await (await CN()).save(String(req.params.tenant), req.body || {}, { userId: req.user!.userId, email: String(req.user!.email || '') }) });
  } catch (err) { next(err); }
});
// Can this server read the portal's signing keys?
router.post('/connector/:tenant/test', authMiddleware, async (req, res, next) => {
  try {
    await (await import('../services/admin.service.js')).assertSystemAdmin(req.user!.userId);
    const c = await (await CN()).get(String(req.params.tenant));
    if (!c?.jwksUrl) { res.json({ success: true, data: { ok: false, message: 'No keys address (JWKS) yet' } }); return; }
    try {
      const r = await fetch(c.jwksUrl, { signal: AbortSignal.timeout(8000) }); const j: any = await r.json().catch(() => null);
      const n = Array.isArray(j?.keys) ? j.keys.length : 0;
      res.json({ success: true, data: { ok: r.ok && n > 0, message: r.ok ? (n ? `Connected: ${n} signing key(s)` : 'The address answered but listed no keys') : `The keys address answered ${r.status}` } });
    } catch { res.json({ success: true, data: { ok: false, message: 'Could not reach the keys address' } }); }
  } catch (err) { next(err); }
});

router.post('/logout', (_req: Request, res: Response) => {
  res.json({ success: true });
});

export default router;
