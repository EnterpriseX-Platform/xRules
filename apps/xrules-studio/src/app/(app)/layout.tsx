'use client';

import { useEffect, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { AppShell } from '@/components/layout/AppShell';
import { useAuth } from '@/lib/store';
import { Welcome } from '@/components/welcome/Welcome';
import { AccountChangedBar } from '@/components/layout/AccountChangedBar';

export default function AppLayout({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const token = useAuth((s) => s.token);
  // null until we have looked at localStorage, so neither page flashes.
  const [signedOut, setSignedOut] = useState<boolean | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const t = localStorage.getItem('xrules_token');
    const out = !t && !token;
    setSignedOut(out);
    // "/" shows the product page to signed-out visitors; every other screen still goes to sign in.
    if (out && pathname !== '/') router.replace('/login');
  }, [token, router, pathname]);

  if (signedOut === null) return null;
  if (signedOut) return pathname === '/' ? <Welcome /> : null;
  // a page shown inside another (the rule editor in a flow step's panel) comes without the shell
  if (typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('embed') === '1') return <div className="min-h-screen bg-white">{children}</div>;
  return <><AccountChangedBar /><AppShell>{children}</AppShell></>;
}
