// Sizes the page frame works out once and every page reads (AppShell publishes them as CSS variables on <main>):
//   --head-h  height of the sticky page head: column names, bulk bars and side panels stick right under it
//   --view-h  what is left of <main> under that head: the most a wide table's own scroll box may take

/** The page heads that stick to the top of the page; one inside a dialog or a fixed panel does not. */
export const pageHeads = (main: HTMLElement) => Array.from(main.querySelectorAll<HTMLElement>('.page-head')).filter(h => !h.closest('[role="dialog"], .fixed'));

/** Heads share the same top, so the tallest decides. Rounded down: half a pixel under the head shows no gap. */
export const headHeight = (heights: number[]) => Math.floor(Math.max(0, ...heights));
export const measureHead = (main: HTMLElement) => headHeight(pageHeads(main).map(h => h.getBoundingClientRect().height));

/** Keeps --head-h and --view-h on <main> right while pages come and go and heads grow; returns the way to stop. */
export function watchHead(main: HTMLElement): () => void {
  let heads: HTMLElement[] | null = null;
  const publish = () => { const h = measureHead(main); main.style.setProperty('--head-h', `${h}px`); main.style.setProperty('--view-h', `${main.clientHeight - h}px`); };
  const size = new ResizeObserver(publish);
  // as long as the heads are the same ones only their size is watched, so a busy page is not measured on every change
  const find = () => {
    const now = pageHeads(main);
    if (heads && now.length === heads.length && now.every((h, i) => h === heads![i])) return;
    heads = now; size.disconnect(); size.observe(main); now.forEach(h => size.observe(h, { box: 'border-box' })); publish();
  };
  const changes = new MutationObserver(find); changes.observe(main, { childList: true, subtree: true }); find();
  return () => { changes.disconnect(); size.disconnect(); };
}

/**
 * How tall a side panel may be so that its last line is on screen without scrolling the page.
 * `top` is where the panel starts now, from the top of <main>; once the page scrolls it stops under the head.
 */
export function panelHeight({ view, head, top, gap = 24, min = 240 }: { view: number; head: number; top: number; gap?: number; min?: number }) {
  return Math.max(min, Math.floor(view - Math.max(top, head) - gap));
}

/** A table gets its own sideways scroll only when it is wider than its box (a pixel of rounding does not count). */
export const isWider = (table: number, box: number) => table > box + 1;

/** Arrow, Home and End keys in a menu of n items; -1 = the key does not move. */
export function menuStep(key: string, at: number, n: number): number {
  if (!n) return -1;
  if (key === 'ArrowDown') return (at + 1) % n;
  if (key === 'ArrowUp') return at <= 0 ? n - 1 : at - 1;
  if (key === 'Home') return 0;
  if (key === 'End') return n - 1;
  return -1;
}
