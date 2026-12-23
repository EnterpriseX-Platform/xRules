'use client';
// In the head of a live product: something of the product itself (steps, settings, reasons, lists) changed and callers do not
// get it yet. Says what in one line and leads to the Approval step. Once it is sent, the line under the tabs says so (PendingLock).
import { Status } from '@/components/ui/frame';

export type Approval = { changed?: boolean; changes?: string[]; review?: { id: string; by?: string; at?: string } | null } | null | undefined;

const SHOWN = 2;
/** The changes in one line: the first two in full, the rest as a count. */
export const changesLine = (changes: string[]): string => {
  const rest = changes.length - SHOWN;
  return [...changes.slice(0, SHOWN), rest > 0 && `and ${rest} more`].filter(Boolean).join(' · ');
};

export function NotApprovedStatus({ approval, onOpen }: { approval: Approval; onOpen: () => void }) {
  if (!approval?.changed || approval.review) return null;
  return <Status tone="attn"><button type="button" className="text-[#0f62fe] hover:underline" onClick={onOpen}>Changes not approved yet</button></Status>;
}

/** Under the title. The Approval step lists them in full, so it is not repeated there. */
export function NotApprovedLine({ approval, onOpen }: { approval: Approval; /** leads to the Approval step */ onOpen?: () => void }) {
  const changes = (approval?.changed && approval.changes) || [];
  if (!changes.length) return null;
  return <span title={changes.join('\n')} className="block truncate">{onOpen && !approval?.review && <><button type="button" className="text-[#0f62fe] hover:underline" onClick={onOpen}>Changes not approved yet</button>: </>}{changesLine(changes)}</span>;
}
