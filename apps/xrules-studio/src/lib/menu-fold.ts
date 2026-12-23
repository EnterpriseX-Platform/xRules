'use client';
// The side menu folded to its icons. Until the person chooses, a window under 1056px starts folded; their choice then holds at
// every width. Kept in this browser for each account. The button is the last row of the menu; the top bar reads it for its logo.
import { useEffect } from 'react';
import { create } from 'zustand';
import { useAuth } from './store';

const FOLD_BELOW = '(max-width: 1055.98px)';
const useFold = create<{ choice: boolean | null; narrow: boolean; set: (s: Partial<{ choice: boolean | null; narrow: boolean }>) => void }>(set => ({ choice: null, narrow: false, set }));

export function useMenuFold(): [boolean, () => void] {
  const user = useAuth(s => s.user?.id || s.user?.email || '');
  const key = `xrules:menu:${user}`;
  const { choice, narrow, set } = useFold();
  useEffect(() => { try { const v = localStorage.getItem(key); set({ choice: v === null ? null : v === 'folded' }); } catch {} }, [key, set]);
  useEffect(() => { const m = window.matchMedia(FOLD_BELOW); const on = () => set({ narrow: m.matches }); on(); m.addEventListener('change', on); return () => m.removeEventListener('change', on); }, [set]);
  const folded = choice ?? narrow;
  return [folded, () => { try { localStorage.setItem(key, folded ? 'open' : 'folded'); } catch {} set({ choice: !folded }); }];
}
