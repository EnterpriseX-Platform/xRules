// Calls and events a simulation left out: its figures were made without them.
export function NotPerformed({ of, className = 'mb-3' }: { of?: string[] | null; className?: string }) {
  return of?.length ? <div className={`text-[13px] text-[#525252] ${className}`}>Not performed in this simulation: {of.join(', ')}</div> : null;
}
