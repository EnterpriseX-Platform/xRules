'use client';
// https://xrules.oneweb.tech with no tenant and nobody remembered: one e-mail field. The e-mail names the tenant
// (one user = one tenant) and the browser goes on to that tenant's sign-in, where the IdP asks for the password.
import { useEffect, useState } from 'react';
import { Logo } from '@/components/ui/Logo';
import { Btn, Input } from '@/components/pipeline/ui';
import { browserPath } from '@/lib/tenant-path';

const BACKEND = process.env.NEXT_PUBLIC_BACKEND_URL || 'http://localhost:4000';

export function RootGate() {
  const [email, setEmail] = useState(() => { try { return localStorage.getItem('xrules_last_email') || ''; } catch { return ''; } });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // an organization whose sign-in connector serves the root address: straight to the portal sign-in
  useEffect(() => {
    fetch(`${BACKEND}/auth/connector`, { cache: 'no-store' }).then(r => r.json()).then(j => {
      if (j?.data?.enabled && j.data.tenant) window.location.href = `${BACKEND}/auth/connector/${encodeURIComponent(j.data.tenant)}/start`;
    }).catch(() => {});
  }, []);
  async function go(e: React.FormEvent) {
    e.preventDefault();
    const v = email.trim().toLowerCase();
    if (!v) return;
    setBusy(true); setError(null);
    try {
      const j = await fetch(`${BACKEND}/auth/where?email=${encodeURIComponent(v)}`, { cache: 'no-store' }).then(r => r.json());
      const to: string | null = j?.data?.signIn || null;
      if (!to) { setError("We couldn't sign you in with that e-mail. Check it or ask your administrator."); return; }
      try { localStorage.setItem('xrules_last_email', v); } catch {}
      window.location.href = `${browserPath(to, null)}?login_hint=${encodeURIComponent(v)}`;
    } catch { setError('The sign-in service is not reachable'); } finally { setBusy(false); }
  }
  return (
    <div className="min-h-screen bg-white flex items-center justify-center p-6">
      <form onSubmit={go} className="w-full max-w-sm space-y-6">
        <div className="flex items-center gap-2.5"><Logo className="h-8 w-8" /><span className="text-lg font-semibold tracking-tight">xRules</span></div>
        <h1 className="text-2xl tracking-tight">Sign in</h1>
        <div>
          <Input id="root-email" label="E-mail" type="email" value={email} onChange={setEmail} />
          {error && <div className="mt-1 text-[12px] text-[#da1e28]">{error}</div>}
        </div>
        <Btn type="submit" disabled={busy || !email.trim()} className="w-full justify-center !pr-4">Continue</Btn>
      </form>
    </div>
  );
}
