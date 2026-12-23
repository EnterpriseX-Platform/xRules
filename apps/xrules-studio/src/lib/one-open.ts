import { useEffect, useRef } from 'react';
// The top bar's menus, the menu drawer of phones, the search and the assistant share one corner of the screen:
// opening one closes the others, so none ever lies over another.
const OPENED = 'xrules:opened';
/** Tell the others that `name` opened. */
export const sayOpened = (name: string) => window.dispatchEvent(new CustomEvent(OPENED, { detail: name }));
/** `name` is open or not; `close` runs when another one opens. */
export function useOneOpen(name: string, open: boolean, close: () => void) {
  const shut = useRef(close); shut.current = close;
  useEffect(() => {
    if (!open) return;
    sayOpened(name);
    const other = (e: Event) => { if ((e as CustomEvent).detail !== name) shut.current(); };
    window.addEventListener(OPENED, other);
    return () => window.removeEventListener(OPENED, other);
  }, [name, open]);
}
