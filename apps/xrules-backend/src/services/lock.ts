// Waiting approval locks the item: what the approver sees (the snapshot taken at submit) is exactly what goes live.
// Withdraw the request to edit again.
import { AppError } from '../utils/errors.js';

export class LockedError extends AppError {
  constructor(what: string) { super('LOCKED_PENDING_APPROVAL', `${what} is waiting for approval and cannot be edited. Withdraw the request to edit it.`, 409); }
}

/** Throws when the item is waiting for approval. Tag-only changes are allowed (display only). */
export function assertEditable(item: { reviewState?: string | null } | null | undefined, what: string, data?: Record<string, any>) {
  if (!item || String(item.reviewState || '').toUpperCase() !== 'PENDING') return;
  if (data && Object.keys(data).length && Object.keys(data).every(k => k === 'tags')) return;
  throw new LockedError(what);
}
