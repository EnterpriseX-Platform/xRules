'use client';
// cmd+A / ctrl+A in any text box selects that box's text (never the page, never a list's "select all").
import { useEffect } from 'react';

const TEXT = /^(text|search|email|url|tel|password|number|)$/;
export function SelectAllKey() {
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'a' || e.shiftKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      if (el?.closest?.('.monaco-editor, [data-own-select-all]')) return;
      if (el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && TEXT.test(el.type))) {
        e.preventDefault(); e.stopPropagation(); (el as HTMLInputElement).select();
      }
    };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  }, []);
  return null;
}
