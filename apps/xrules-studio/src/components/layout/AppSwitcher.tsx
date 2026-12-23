'use client';
// The app switcher, top left: My work, the app on screen, the others this person may open, and All apps (the launcher).
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { waitingOf } from '@/lib/work';
import { useApps, appForPath, rememberApp, appHref } from '@/lib/apps';
import { usePerms } from '@/lib/perms';
import { useOneOpen } from '@/lib/one-open';
import { AppIcon } from './AppIcon';

export function AppSwitcher() {
  const [open, setOpen] = useState(false);
  const pathname = usePathname() || '/';
  const { apps } = useApps(); const perms = usePerms();
  const ref = useRef<HTMLDivElement>(null);
  const cur = appForPath(pathname, apps, perms);
  // the same feed as the bell and the side menu, so all three say the same number
  const { data: home } = useQuery({ queryKey: ['home'], queryFn: () => api.get<any>('/platform/home'), enabled: open, retry: false });
  const waiting = waitingOf(home);
  useEffect(() => {
    if (!open) return;
    const off = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', off); document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', off); document.removeEventListener('keydown', esc); };
  }, [open]);
  useEffect(() => setOpen(false), [pathname]);
  useOneOpen('apps', open, () => setOpen(false));
  const row = (a: typeof apps[number], current = false) => (
    <Link key={a.id} href={appHref(a.id)} prefetch={false} onClick={() => { rememberApp(a.id); setOpen(false); }}
      className={`flex items-center gap-3 h-10 px-4 text-[14px] hover:bg-[#f4f4f4] hover:no-underline ${current ? 'font-semibold text-[#0f62fe] bg-[#edf5ff]' : 'text-[#161616]'}`}>
      <AppIcon name={a.id} size={20} /><span className="flex-1">{a.name}</span>{a.id === 'approvals' && !!waiting && <span className="nav-count" aria-label={`${waiting} waiting for you`}>{waiting > 99 ? '99+' : waiting}</span>}
    </Link>
  );
  return (
    <div ref={ref} className="relative shrink-0">
      <button type="button" disabled={!apps.length} aria-label="Switch app" aria-expanded={open} onClick={() => setOpen(o => !o)}
        title="Switch app"
        className={`h-14 w-12 sm:w-[56px] flex items-center justify-center text-white hover:bg-[#333333] ${open ? 'bg-[#333333]' : ''}`}>
        <AppIcon name="switcher" size={20} />
      </button>
      {open && (
        <div role="menu" className="absolute left-2 top-[60px] z-50 w-[280px] bg-white text-[#161616] py-2">
          <Link href="/my-work" prefetch={false} onClick={() => setOpen(false)} aria-current={pathname === '/my-work' ? 'page' : undefined} className="block h-10 leading-10 px-4 text-[14px] text-[#161616] hover:bg-[#f4f4f4] hover:no-underline border-b border-[#e0e0e0] mb-1">My work</Link>
          {cur && <><div className="px-4 pt-1 pb-1 text-[12px] font-semibold text-[#6f6f6f]">Current</div>{row(cur, true)}</>}
          {apps.some(a => a.id !== cur?.id) && <div className="px-4 pt-3 pb-1 text-[12px] font-semibold text-[#6f6f6f]">Switch to</div>}
          {apps.filter(a => a.id !== cur?.id).map(a => row(a))}
          <div className="mt-2 border-t border-[#e0e0e0]"><Link href="/" prefetch={false} className="block h-10 leading-10 px-4 text-[14px] text-[#0f62fe] hover:bg-[#f4f4f4]">All apps</Link></div>
        </div>
      )}
    </div>
  );
}
