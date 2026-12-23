'use client';
import { useState } from 'react';

/** The part of a form that has good defaults: folded until somebody wants to differ. `open` when a value here already differs; read once, so it never folds under the cursor. */
export function MoreOptions({ children, open }: { children: React.ReactNode; open?: boolean }) {
  const [atStart] = useState(!!open);
  return (
    <details open={atStart || undefined}>
      <summary className="h-10 flex items-center cursor-pointer text-[14px] text-[#0f62fe]">More options</summary>
      <div className="pt-1 space-y-4">{children}</div>
    </details>
  );
}
