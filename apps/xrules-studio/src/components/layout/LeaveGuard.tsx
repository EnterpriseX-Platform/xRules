'use client';
// Put on a page that keeps changes until Save: while `when` is true, links, the project menu and the search ask before the
// page is left, and the browser asks before the tab is closed or reloaded.
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Modal } from '@/components/pipeline/ui';
import { leavesTo, setGuard } from '@/lib/leave';

export function LeaveGuard({ when }: { when: boolean }) {
  const router = useRouter();
  const [go, setGo] = useState<(() => void) | null>(null);
  useEffect(() => {
    if (!when) return;
    const closing = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    // heard before the link itself (capture), which would go at once
    const press = (e: MouseEvent) => {
      const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null; if (!a) return;
      const to = leavesTo({ href: a.href, target: a.target, download: a.hasAttribute('download') }, { button: e.button, meta: e.metaKey, ctrl: e.ctrlKey, shift: e.shiftKey, alt: e.altKey }, window.location.href);
      if (to) { e.preventDefault(); e.stopPropagation(); setGo(() => () => router.push(to)); }
    };
    const off = setGuard(x => setGo(() => x));
    window.addEventListener('beforeunload', closing); document.addEventListener('click', press, true);
    return () => { off(); window.removeEventListener('beforeunload', closing); document.removeEventListener('click', press, true); };
  }, [when, router]);
  if (!go) return null;
  return (
    <Modal title="Leave without saving?" danger submitLabel="Leave" onClose={() => setGo(null)} onSubmit={() => { const x = go; setGo(null); x(); }}>
      <p>The changes on this page are not saved.</p>
    </Modal>
  );
}
