import type { Made } from '@/lib/topicMakes';

export type FieldOption = { value: string; label: string };
/** The values a product works out, for the choice of what a simulation measures: the last steps give the answer, so they come first. */
export function measureFields(made: Made[]): FieldOption[] {
  const seen = new Set<string>();
  return [...made].sort((a, b) => b.order - a.order).filter(x => !seen.has(x.path) && !!seen.add(x.path)).map(x => ({ value: x.path, label: x.label }));
}
const FITS = { limit: /\b(limit|line|loan amount|approved amount)\b/i, risk: /\b(pd|(probability|chance) of (default|going bad))\b/i, rate: /^interest$|\b(interest rate|rate of interest|apr)\b/i };
/** The field that is most likely the limit, the risk or the interest rate, by its name; empty when none fits, so nothing is measured by mistake. */
export function guessField(fields: FieldOption[], what: keyof typeof FITS): string {
  const words = (s: string) => s.replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/[_.]/g, ' ');
  return fields.find(f => FITS[what].test(words(f.value)) || FITS[what].test(words(f.label)))?.value || '';
}
