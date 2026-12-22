// The Find box answers while typing and writes its words to the address a moment later. The address comes back after each
// write, sometimes after more letters were typed: that must not undo the typing. A change made elsewhere (Back, a link) must fill the box.

/** What an arriving address means for the box: the words to show, or null to leave the typing alone. `written`: the words the
 *  box sent to the address that have not come back yet, oldest first. */
export function onAddress(kept: string, written: string[]): { show: string | null; written: string[] } {
  const i = written.indexOf(kept);
  return i < 0 ? { show: kept, written: [] } : { show: null, written: written.slice(i + 1) };
}
