'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Logo } from '@/components/ui/Logo';
import { authApi } from '@/lib/api';
import { useAuth } from '@/lib/store';

const BACKEND = process.env.NEXT_PUBLIC_BACKEND_URL || 'http://localhost:4000';
const SSO_ERRORS: Record<string, string> = {
  no_account: 'No xRules account uses that e-mail. Ask an administrator to add you.',
  disabled: 'This account is disabled',
  no_email: 'The identity provider did not send an e-mail address',
  denied: 'Sign-in was cancelled',
  expired: 'Sign-in took too long. Try again.',
  off: 'Single sign-on is turned off',
  failed: 'Single sign-on failed. Try again or use your password.',
};

export default function LoginPage() {
  const router = useRouter();
  const setAuth = useAuth((s) => s.setAuth);
  // pre-fill the last email used on this browser
  useEffect(() => { try { const e = localStorage.getItem('xrules_last_email'); if (e) setEmail(e); } catch {} }, []);
  const [email, setEmail] = useState('');
  const [signupOpen, setSignupOpen] = useState(false);
  useEffect(() => { fetch(`${BACKEND}/auth/signup-open`).then(r => r.json()).then(j => setSignupOpen(j?.data?.open !== false)).catch(() => setSignupOpen(false)); }, []);
  const [sso, setSso] = useState<{ enabled: boolean; label: string } | null>(null);
  useEffect(() => { fetch(`${BACKEND}/auth/sso`).then(r => r.json()).then(j => setSso(j?.data || null)).catch(() => setSso(null)); }, []);
  const ssoError = typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('sso') : null;
  const startSso = () => {
    const q = new URLSearchParams();
    const next = new URLSearchParams(window.location.search).get('next'); if (next) q.set('next', next);
    if (email) q.set('login_hint', email);
    window.location.href = `${BACKEND}/auth/sso/start?${q}`;
  };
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
      router.push(next || (res.user?.isSystemAdmin && !res.workspace?.id ? `/admin` : `/projects`));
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

        {ssoError && <div className="pill pill-danger">{SSO_ERRORS[ssoError] || SSO_ERRORS.failed}</div>}

        {sso?.enabled && (
          <>
            <button type="button" onClick={startSso} className="btn-primary w-full justify-center">{sso.label || 'Sign in with FactoryX'}</button>
            <div className="flex items-center gap-3 text-[12px] text-subtle"><span className="h-px flex-1 bg-[#e0e0e0]" />or with your password<span className="h-px flex-1 bg-[#e0e0e0]" /></div>
          </>
        )}

        <form onSubmit={submit} className="space-y-4">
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

          <button type="submit" disabled={loading} className={`${sso?.enabled ? 'btn-secondary' : 'btn-primary'} w-full justify-center disabled:opacity-50`}>
            {loading ? 'Signing in…' : 'Sign in'}
          </button>
        </form>

        {signupOpen && <div className="text-center text-sm text-subtle">
          No account?{' '}
          <Link href="/signup" className="text-accent hover:underline">Sign up</Link>
        </div>}
      </div>
    </div>
  );
}
