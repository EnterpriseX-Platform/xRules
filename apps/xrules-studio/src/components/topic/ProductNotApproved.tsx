'use client';
// In the head of a live product: something of the product itself (steps, settings, reasons, lists) changed and callers do not
// get it yet. Says what in one line and leads to the Approval step, or to the request when it is already sent.
import Link from 'next/link';
import { Status } from '@/components/ui/frame';

export type Approval = { changed?: boolean; changes?: string[]; review?: { id: string; by?: string; at?: string } | null } | null | undefined;

const SHOWN = 2;
/** The changes in one line: the first two in full, the rest as a count. */
export const changesLine = (changes: string[]): string => {
  const rest = changes.length - SHOWN;
  return [...changes.slice(0, SHOWN), rest > 0 && `and ${rest} more`].filter(Boolean).join(' · ');
};

export function NotApprovedStatus({ approval, projectId, onOpen }: { approval: Approval; projectId: string; onOpen: () => void }) {
  if (!approval?.changed) return null;
  const { review } = approval; const link = 'text-[#0f62fe] hover:underline';
  return <Status tone="attn">{review
    ? <Link href={`/p/${projectId}/approvals?review=${review.id}`} className={link}>Waiting for approval{review.by ? `, sent by ${review.by}` : ''}</Link>
    : <button type="button" className={link} onClick={onOpen}>Changes not approved yet</button>}</Status>;
}

/** Under the title. The Approval step lists them in full, so it is not repeated there. */
export function NotApprovedLine({ approval }: { approval: Approval }) {
  const changes = (approval?.changed && approval.changes) || [];
  if (!changes.length) return null;
  return <span title={changes.join('\n')} className="block truncate">{changesLine(changes)}</span>;
}
