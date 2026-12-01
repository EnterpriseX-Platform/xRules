'use client';
// Shown when the account was switched (or signed out) in another tab of this site. The tab keeps its page
// as it was; nothing more is sent until it is reloaded under the new account.
import { useEffect, useState } from 'react';
import { accountChanged, storedUserEmail, tabUserEmail } from '@/lib/api';

export function AccountChangedBar() {
  const [now, setNow] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    accountChanged(); // records this tab's account on first render
    const check = () => { if (accountChanged()) setNow(storedUserEmail()); };
    const onStorage = (e: StorageEvent) => { if (!e.key || e.key === 'xrules-auth' || e.key === 'xrules_token') check(); };
    window.addEventListener('storage', onStorage);
    window.addEventListener('xr-account-changed', check);
    return () => { window.removeEventListener('storage', onStorage); window.removeEventListener('xr-account-changed', check); };
  }, []);
  if (now === undefined) return null;
  return (
    <div role="status" data-testid="account-changed" className="fixed top-0 inset-x-0 z-[100] flex items-center gap-3 px-4 h-10 text-[14px] bg-[#fcf4d6] text-[#161616] border-b border-[#f1c21b]">
      <span>{now ? <>Signed in as <b>{now}</b> now</> : 'Signed out'} · this tab is still {tabUserEmail()}</span>
      <button type="button" className="underline" onClick={() => window.location.reload()}>{now ? 'Reload' : 'Sign in'}</button>
    </div>
  );
}
