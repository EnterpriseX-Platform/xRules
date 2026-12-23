'use client';
// The side menu folded to its icons. The person decides; no page folds it. Kept in this browser for each account.
// The button is in the top bar, over the menu it folds, so both read it from here.
import { useEffect } from 'react';
import { create } from 'zustand';
import { useAuth } from './store';

const useFold = create<{ folded: boolean; set: (f: boolean) => void }>(set => ({ folded: false, set: folded => set({ folded }) }));

export function useMenuFold(): [boolean, () => void] {
  const user = useAuth(s => s.user?.id || s.user?.email || '');
  const key = `xrules:menu-folded:${user}`;
  const { folded, set } = useFold();
  useEffect(() => { try { set(localStorage.getItem(key) === '1'); } catch {} }, [key, set]);
  return [folded, () => { try { if (folded) localStorage.removeItem(key); else localStorage.setItem(key, '1'); } catch {} set(!folded); }];
}
