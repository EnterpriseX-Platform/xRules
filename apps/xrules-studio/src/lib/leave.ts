// Leaving a page that holds something not saved: every way out inside the Studio asks first (components/layout/LeaveGuard).
/** Where a pressed link leads when it takes this tab to another page of the Studio; null = nothing here is lost. */
export function leavesTo(link: { href: string; target?: string; download?: boolean }, key: { button: number; meta: boolean; ctrl: boolean; shift: boolean; alt: boolean }, here: string): string | null {
  if (key.button !== 0 || key.meta || key.ctrl || key.shift || key.alt || link.download || (link.target && link.target !== '_self')) return null;
  let to: URL, from: URL; try { from = new URL(here); to = new URL(link.href, here); } catch { return null; }
  // another site is a full page load, and the browser itself asks then
  return to.origin !== from.origin || to.pathname === from.pathname ? null : `${to.pathname}${to.search}${to.hash}`;
}

type Ask = (go: () => void) => void;
let guard: Ask | null = null;
export function setGuard(ask: Ask) { guard = ask; return () => { if (guard === ask) guard = null; }; }
/** Go somewhere from a menu or the search: at once, or after the open page has asked about what is not saved. */
export const leave = (go: () => void) => { if (guard) guard(go); else go(); };
