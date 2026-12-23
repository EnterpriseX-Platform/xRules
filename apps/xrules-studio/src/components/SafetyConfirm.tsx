'use client';
// Safety switches (approval required, self-approval in testing mode, act-as, teams decide permissions):
// a typed confirm, then the change is sent with confirm: true and written to the audit trail by the server.
import { useState } from 'react';
import { Modal, Input } from '@/components/pipeline/ui';

export function SafetyConfirm({ title, what, onConfirm, onClose, error, busy }: { title: string; what: string; onConfirm: () => void; onClose: () => void; error?: string | null; busy?: boolean }) {
  const [typed, setTyped] = useState('');
  return (
    <Modal title={title} danger onClose={onClose} onSubmit={onConfirm} submitLabel={busy ? 'Saving…' : 'Change'} submitDisabled={typed.trim().toUpperCase() !== 'CHANGE' || busy} error={error}>
      <p className="text-[14px] mb-4">{what} This change is recorded in the change history.</p>
      <Input label='Type CHANGE to confirm' id="safety-confirm" value={typed} onChange={setTyped} />
    </Modal>
  );
}

/** Carbon-style switch (no native checkbox). */
export function Switch({ on, disabled, onClick, label }: { on: boolean; disabled?: boolean; onClick: () => void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={onClick}
      className={`h-6 w-11 relative shrink-0 ${on ? 'bg-[#0f62fe]' : 'bg-[#8d8d8d]'} disabled:opacity-50`}>
      <span className={`absolute top-1 h-4 w-4 bg-white ${on ? 'left-6' : 'left-1'}`} />
    </button>
  );
}
