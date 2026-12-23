'use client';
// One on/off setting: its name, what it means now, and the switch.
import type { ReactNode } from 'react';
import { Switch } from '@/components/SafetyConfirm';

export function SettingRow({ label, now, on, disabled, onClick, saved }: { label: string; /** what holds with the switch as it is */ now: ReactNode; on: boolean; disabled?: boolean; onClick: () => void; saved?: boolean }) {
  return (
    <div className="flex items-start justify-between gap-4 py-3 first:pt-0 last:pb-0 text-[14px]">
      <div className="min-w-0"><div className="text-[#161616]">{label}{saved && <span role="status" className="ml-2 text-[13px] text-[#198038]">Saved</span>}</div>
        <div className="text-[13px] leading-5 text-[#525252]">{on ? 'On' : 'Off'}: {now}</div></div>
      <Switch label={label} on={on} disabled={disabled} onClick={onClick} />
    </div>
  );
}
