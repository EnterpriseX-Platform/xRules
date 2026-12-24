/** What was typed, as a number. A text that is none ("90 days") goes to the server as it is, which says what is wrong: NaN is sent as null,
 *  and null means "never" or "no limit". */
export const typedNumber = (text: string): number | string => { const t = text.trim(), n = Number(t); return t && Number.isFinite(n) ? n : t; };
