'use client';
// Back from the identity provider: swap the one-minute ticket (URL fragment, never sent to a server log) for xRules tokens.
import { withTenant } from '@/lib/tenant-path';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { authApi } from '@/lib/api';
import { useAuth } from '@/lib/store';

export default function SsoReturnPage() {
  const router = useRouter();
  const setAuth = useAuth((s) => s.setAuth);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const h = new URLSearchParams(window.location.hash.slice(1));
    const ticket = h.get('ticket'); const next = h.get('next');
    history.replaceState(null, '', window.location.pathname);
    if (!ticket) { router.replace('/login?sso=expired'); return; }
    authApi.ssoExchange(ticket).then((res: any) => {
      const tenant = res.user?.tenantId || 'default';
      try { localStorage.setItem('xrules_last_email', res.user?.email || ''); } catch {}
      setAuth(res.access_token, res.user, res.workspace || { id: '', slug: tenant, name: tenant }, res.refresh_token);
      const slug = res.workspace?.slug || tenant;
      try { localStorage.setItem('xrules_last_tenant', slug); } catch {}
      router.replace(withTenant(next && next.startsWith('/') && !next.startsWith('//') ? next : '/projects', slug));
    }).catch(() => { setFailed(true); router.replace('/login?sso=expired'); });
  }, [router, setAuth]);
  return <div className="min-h-screen bg-bg flex items-center justify-center p-6 text-sm text-subtle">{failed ? 'Sign-in expired' : 'Signing in…'}</div>;
}
