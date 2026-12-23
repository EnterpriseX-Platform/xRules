'use client';
// Said in place of a page the person's teams may not view, so nobody takes an empty list for "there is nothing".
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { usePerms } from '@/lib/perms';
import { closedPage } from '@/lib/page-view';

/** The sentence of the API when a team of the person may not view one item (403); null for any other answer, also for a closed project. */
export const notYours = (error: unknown): string | null => ((error as any)?.status === 403 && /cannot view/i.test(String((error as any).message)) ? String((error as any).message) : null);

export function NoView({ says }: { says: string }) {
  return (
    <div className="page-pad">
      <div data-testid="no-view" className="w-full max-w-[480px] bg-white border border-[#e0e0e0] p-6">
        <h1 className="m-0 text-[20px] leading-7 font-normal text-[#161616]">{says}</h1>
        <p className="mt-2 mb-6 text-[14px] leading-5 text-[#525252]">An administrator can give your team the right View.</p>
        <Link href="/my-work" prefetch={false} className="h-9 rounded px-3.5 inline-flex items-center text-[13px] bg-[#0f62fe] text-white hover:bg-[#0353e9] hover:no-underline">Go to My work</Link>
      </div>
    </div>
  );
}

/** The page, or the sentence when no team of the person may view anything on it. */
export function ViewGate({ children }: { children: React.ReactNode }) {
  const says = closedPage(usePathname() || '/', usePerms());
  return says ? <NoView says={says} /> : <>{children}</>;
}
