// Where the keyboard focus goes in dialogs (Modal, pipeline/ui) and side panels (WorkArea, ui/frame). The rules are plain
// functions; the few that read the page are at the end.

/** Tab in a dialog: `before` and `after` count what can be reached on each side of the focus. null = the browser's own step stays inside. */
export function holdTab(before: number, after: number, back: boolean): 'first' | 'last' | null {
  if (back) return before ? null : 'last';
  return after ? null : 'first';
}
const NOT_TYPED = ['file', 'hidden', 'button', 'submit', 'reset', 'image'];
/** A field to fill in: the first one has the focus when a dialog opens. A file input is drawn as a drop zone and would show no focus. */
export const isField = (tag: string, type = '') => /^(textarea|select)$/i.test(tag) || (/^input$/i.test(tag) && !NOT_TYPED.includes(type.toLowerCase()));

/** The last key pressed, or null after a click. */
export type LastKey = { key: string; at: number } | null;
/**
 * Was the item in the panel opened with Enter or Space just now? Then the focus follows it into the panel. A click, an item
 * that opened by itself (a run finished, the address was read) and a press in a field or on a check box leave the focus alone.
 */
export const openedByKey = (last: LastKey, now: number, onField: boolean) => !!last && !onField && (last.key === 'Enter' || last.key === ' ') && now - last.at < 1000;

// ---- reading the page
const STOPS = 'a[href], button, input, select, textarea, summary, iframe, [tabindex], [contenteditable="true"]';
/** Everything Tab reaches inside the element, in order. */
export const tabStops = (el: HTMLElement) => Array.from(el.querySelectorAll<HTMLElement>(STOPS)).filter(x => x.tabIndex >= 0 && !x.matches(':disabled') && x.getClientRects().length > 0);
export const onField = (el: Element | null) => !!el?.matches('input, select, textarea, [contenteditable="true"], [role="checkbox"], [role="radio"], [role="switch"]');
/** The dialog drawn last lies on top: only that one answers to the keyboard. */
export const isTopDialog = (el: Element) => { const all = document.querySelectorAll('[role="dialog"][aria-modal="true"]'); return all[all.length - 1] === el; };
/** Keeps Tab inside the dialog. The focus on something drawn over it (search, assistant) is left alone. */
export function keepTabIn(dialog: HTMLElement, e: KeyboardEvent) {
  const on = document.activeElement; const inside = dialog.contains(on);
  if (!inside && on && on !== document.body && !on.closest('main')) return;
  const stops = tabStops(dialog); if (!stops.length) { e.preventDefault(); return; }
  const side = (bit: number) => (inside ? stops.filter(x => x !== on && on!.compareDocumentPosition(x) & bit).length : 0);
  const to = holdTab(side(Node.DOCUMENT_POSITION_PRECEDING), side(Node.DOCUMENT_POSITION_FOLLOWING), e.shiftKey);
  if (to) { e.preventDefault(); stops[to === 'first' ? 0 : stops.length - 1].focus(); }
}
