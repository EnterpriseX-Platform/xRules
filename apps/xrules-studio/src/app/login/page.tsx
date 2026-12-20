'use client';
import { lastApp } from '@/lib/apps';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Logo } from '@/components/ui/Logo';
import { authApi } from '@/lib/api';
import { useAuth } from '@/lib/store';
import { withTenant, currentTenant } from '@/lib/tenant-path';

const BACKEND = process.env.NEXT_PUBLIC_BACKEND_URL || 'http://localhost:4000';
const SSO_ERRORS: Record<string, string> = {
  no_account: 'No xRules account uses that e-mail. Ask an administrator to add you.',
  disabled: 'This account is disabled',
  no_email: 'The identity provider did not send an e-mail address',
  denied: 'Sign-in was cancelled',
  expired: 'Sign-in took too long. Try again.',
  off: 'Single sign-on is turned off',
  failed: 'Sign-in failed',
  unavailable: 'The sign-in service is not reachable',
  no_role: 'Your organization account has no role that opens xRules. Ask your administrator.',
  no_portal_session: 'Sign in to your organization portal first, then open xRules again.',
};

export default function LoginPage() {
  const router = useRouter();
  const setAuth = useAuth((s) => s.setAuth);
  // pre-fill the last email used on this browser
  useEffect(() => { try { const e = localStorage.getItem('xrules_last_email'); if (e) setEmail(e); } catch {} }, []);
  const [email, setEmail] = useState('');
  const [signupOpen, setSignupOpen] = useState(false);
  useEffect(() => { fetch(`${BACKEND}/auth/signup-open`).then(r => r.json()).then(j => setSignupOpen(j?.data?.open !== false)).catch(() => setSignupOpen(false)); }, []);
  // One sign-in: the IdP. /login sends the browser straight there; ?local=1 is the hidden break-glass password form,
  // and a failed or unreachable IdP shows a plain error with Try again (no automatic retry, so no loop).
  const [mode, setMode] = useState<'wait' | 'local' | 'error'>('wait');
  const [ssoError, setSsoError] = useState<string | null>(null);
  const startSso = () => {
    const q = new URLSearchParams();
    const next = new URLSearchParams(window.location.search).get('next'); if (next) q.set('next', next);
    let hint = ''; try { hint = localStorage.getItem('xrules_last_email') || ''; } catch {}
    if (hint) q.set('login_hint', hint);
    window.location.href = `${BACKEND}/auth/sso/start?${q}`;
  };
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    if (p.get('local') === '1') { setMode('local'); return; }
    if (p.get('sso')) { setSsoError(p.get('sso')); setMode('error'); return; }
    // an organization with a sign-in connector: the portal's own sign-in, no xRules password
    const t = currentTenant();
    fetch(`${BACKEND}/auth/connector${t ? `?tenant=${encodeURIComponent(t)}` : ''}`, { cache: 'no-store' }).then(r => r.json()).catch(() => null).then(cj => {
      if (cj?.data?.enabled && cj.data.tenant) {
        const next = p.get('next');
        window.location.href = `${BACKEND}/auth/connector/${encodeURIComponent(cj.data.tenant)}/start${next ? `?next=${encodeURIComponent(next)}` : ''}`;
        return;
      }
      fetch(`${BACKEND}/auth/sso`).then(r => r.json()).then(j => {
        if (j?.data?.enabled) startSso(); else setMode('local');
      }).catch(() => { setSsoError('unavailable'); setMode('error'); });
    });
  }, []);
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const res = await authApi.login(email, password);
      const tenant = res.user?.tenantId || 'default';
      try { localStorage.setItem('xrules_last_email', email); } catch {}
      setAuth(
        res.access_token || res.token,
        res.user,
        res.workspace || { id: '', slug: tenant, name: tenant },
        res.refresh_token,
      );
      const next = new URLSearchParams(window.location.search).get('next');
      const slug = res.workspace?.slug || tenant;
      try { localStorage.setItem('xrules_last_tenant', slug); } catch {}
      router.push(res.user?.isSystemAdmin && !res.workspace?.id ? `/admin` : withTenant(next || (lastApp() ? `/${lastApp()}` : '/'), slug));
    } catch (e: any) {
      setError(e.message || 'Login failed');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen bg-bg flex items-center justify-center p-6">
      <div className="card w-full max-w-md p-8 space-y-6 relative">
        <div className="flex items-center gap-2.5">
          <Logo className="h-8 w-8" />
          <span className="text-lg font-semibold tracking-tight">xRules</span>
        </div>

        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">Sign in</h1>
          <p className="text-sm text-subtle">Open-source decision management platform</p>
        </div>

        {mode === 'error' && (
          <>
            <div className="pill pill-danger">{SSO_ERRORS[ssoError || ''] || SSO_ERRORS.failed}</div>
            <button type="button" onClick={startSso} className="btn-primary w-full justify-center">Try again</button>
          </>
        )}

        {mode === 'local' && <form onSubmit={submit} className="space-y-4">
          <div>
            <label htmlFor="login-email" className="label-section block mb-1.5">Email</label>
            <input id="login-email"
              type="email"
              required
              className="input w-full"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>
          <div>
            <label htmlFor="login-password" className="label-section block mb-1.5">Password</label>
            <input id="login-password"
              type="password"
              required
              className="input w-full"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>

          {error && (
            <div className="pill pill-danger">{error}</div>
          )}

          <button type="submit" disabled={loading} className="btn-primary w-full justify-center disabled:opacity-50">
            {loading ? 'Signing in…' : 'Sign in'}
          </button>
        </form>}

        {mode === 'local' && signupOpen && <div className="text-center text-sm text-subtle">
          No account?{' '}
          <Link href="/signup" className="text-accent hover:underline">Sign up</Link>
        </div>}
      </div>
    </div>
  );
}
