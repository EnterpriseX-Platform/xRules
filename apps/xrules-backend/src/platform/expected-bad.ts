// The expected bad rates of a product by score band, as a person saves them. A backtest whose rows say who turned bad works the rates out
// and names the field it read (`from`); rates somebody typed have no `from`, and a later backtest does not replace those (takeExpected).
const isMap = (x: any): x is Record<string, any> => !!x && typeof x === 'object' && !Array.isArray(x);
/** Not changed: the rate itself, or as the form shows it, in percent with one decimal (0.1333 is shown, and sent back, as 13.3). */
const sameRate = (was: any, sent: any) => typeof was === 'number' && typeof sent === 'number' && (was === sent || Math.abs(Math.round(was * 1000) / 1000 - sent) < 1e-9);
const sameRates = (was: Record<string, any>, sent: Record<string, any>) => { const bands = Object.keys(was); return bands.length === Object.keys(sent).length && bands.every(b => sameRate(was[b], sent[b])); };

/** What is kept when `sent` is saved over `was`: rates that did not change stay as exact as they were worked out and keep where they came from,
 *  any other rate makes all of them typed. Only a backtest says where rates come from, so `from` in what is sent is not read. */
export function savedRates(was: any, sent: any): any {
  if (!isMap(sent)) return sent;
  const { from: _said, ...rest } = sent; if (!isMap(sent.byBand)) return rest;
  const { from, ...before } = isMap(was) ? was : ({} as Record<string, any>); const byBand = isMap(before.byBand) ? before.byBand : {};
  return sameRates(byBand, sent.byBand) ? { ...before, ...rest, byBand, ...(from !== undefined && { from }) } : { ...before, ...rest };
}
