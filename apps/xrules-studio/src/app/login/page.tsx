'use client';
import { lastApp } from '@/lib/apps';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { SignInFrame, SignInError } from '@/components/auth/SignInFrame';
import { Btn, Input } from '@/components/pipeline/ui';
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
      try { localStorage.setItem('xrules_last_email', res.user?.email || email); } catch {}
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

  // on the way to the sign-in service: nothing to read or press yet
  if (mode === 'wait') return <div className="min-h-screen bg-[#f4f4f4]" aria-busy="true" />;
  if (mode === 'error') return (
    <SignInFrame title="Sign in">
      <SignInError>{SSO_ERRORS[ssoError || ''] || SSO_ERRORS.failed}</SignInError>
      <Btn type="button" onClick={startSso} className="w-full !h-10">Try again</Btn>
    </SignInFrame>
  );
  return (
    <SignInFrame title="Sign in">
      <form onSubmit={submit} className="space-y-4">
        <Input id="login-email" label="Username or e-mail" autoComplete="username" autoFocus={!email} value={email} onChange={setEmail} />
        <Input id="login-password" label="Password" type="password" autoComplete="current-password" value={password} onChange={setPassword} />
        {error && <SignInError>{error}</SignInError>}
        <Btn type="submit" disabled={loading || !email.trim() || !password} className="w-full !h-10 !mt-6">Sign in</Btn>
      </form>
      {signupOpen && <div className="text-[14px] text-[#525252]">No account? <Link href="/signup" className="text-[#0f62fe] hover:underline">Create one</Link></div>}
    </SignInFrame>
  );
}
