'use client';
// A page body somebody may read but not change. Every field and button inside is off, and the buttons that only
// remove something are gone. Editors with search, pages or tabs of their own keep those working: they get
// `fields={false}` here and lock only their editable part with <Locked>.
import { createContext, useContext } from 'react';

const Ctx = createContext(false);
export const useReadOnly = () => useContext(Ctx);
const CLS = 'm-0 p-0 border-0 min-w-0 [&:disabled_button[aria-label^=Remove]]:hidden [&:disabled_[data-edit]]:hidden';

export function Locked({ children, className = '' }: { children: React.ReactNode; className?: string }) {
  return <fieldset disabled={useReadOnly()} className={`${CLS} ${className}`}>{children}</fieldset>;
}
export function ReadOnly({ when, fields = true, className, children }: { when: boolean; fields?: boolean; className?: string; children: React.ReactNode }) {
  const outer = useReadOnly();
  return <Ctx.Provider value={when || outer}>{fields ? <Locked className={className}>{children}</Locked> : children}</Ctx.Provider>;
}
