'use client';
// Ask the people who bring data in for a field the decision needs; until it arrives, test with a sample value.
import { useState } from 'react';
import { AskForData } from '@/components/vocab/AskForData';

export function RequestData({ projectId, topicId, ruleId, className = '' }: { projectId: string; topicId?: string; ruleId?: string; className?: string }) {
  const [open, setOpen] = useState(false); const [sent, setSent] = useState(false);
  return (
    <>
      <button type="button" className={`h-8 px-2 text-[13px] text-[#0f62fe] hover:bg-[#e8e8e8] ${className}`} onClick={() => setOpen(true)}>{sent ? 'Requested · request more data' : 'Request data'}</button>
      {open && <AskForData projectId={projectId} topicId={topicId} ruleId={ruleId} name="" onDone={() => { setOpen(false); setSent(true); }} onClose={() => setOpen(false)} />}
    </>
  );
}
