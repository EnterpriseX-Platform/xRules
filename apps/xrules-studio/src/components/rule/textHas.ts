// Does a text contain another: one of its items when the text lists codes ("M002:M003", "TH, SG"), else a part of it.
// The same rule as the API (table-eval.ts, textHas): an address or a sentence has commas and colons too, and is no list.
const CODE = new RegExp('^[\\p{L}\\p{M}\\p{N}_.-]*$', 'u');
export function textHas(text: string, want: string): boolean {
  if (!/[:,]/.test(text)) return text.includes(want);
  const w = want.trim(); const items = /[:,\s]/.test(w) ? null : text.split(/[:,]/).map(x => x.trim());
  return items && items.every(x => CODE.test(x)) ? items.includes(w) : text.includes(w);
}
