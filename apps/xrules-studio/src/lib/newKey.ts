let made = 0;
/** An id for a new line, part or row. Thousands can be made in the same millisecond (an import), so each carries its place in
 *  the count of this page; the last letters part it from what another window makes at the same moment. */
export const newKey = (first: string) => `${first}${Date.now().toString(36)}${(made++ % 1679616).toString(36).padStart(4, '0')}${Math.random().toString(36).slice(2, 5)}`;
