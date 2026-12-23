// What a call was about, in the words of the person looking for it: the product it answered for, and what came out.
const obj = (v: any): Record<string, any> => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const text = (v: any): string => (typeof v === 'string' ? v.trim() : '');
/** What the caller got: an API answer keeps it in its body. */
export const answerOf = (output: any): Record<string, any> => { const o = obj(output), b = obj(o.body); return { ...b, ...o }; };

/** One operation answers for many products, so the product comes first and the operation after it. */
export function callName(r: { ruleName?: string | null; /** its name, when the call kept which product answered */ product?: string | null; input?: any; output?: any }): { name: string; via: string } {
  const ran = text(r.ruleName) || 'Unnamed'; const i = obj(r.input);
  const product = text(r.product) || text(answerOf(r.output).product) || text(obj(i.params).product) || text(obj(i.body).product);
  return product && product !== ran ? { name: product, via: ran } : { name: ran, via: '' };
}

const count = (n: any, one: string, many = `${one}s`) => (Number(n) > 0 ? [`${n} ${Number(n) === 1 ? one : many}`] : []);
/** The outcome in one word, then the errors, warnings and skipped checks among its findings. */
export function callOutcome(r: { status?: string | null; output?: any }): string {
  const a = answerOf(r.output), s = obj(a.summary);
  const word = String(r.status).toUpperCase() === 'FAILED' ? 'No decision' : text(a.outcome) || (a.passed === false ? 'Fail' : a.passed === true ? 'Pass' : '');
  return [word.charAt(0).toUpperCase() + word.slice(1), ...count(s.error, 'error'), ...count(s.warning, 'warning'), ...count(s.skipped, 'skipped', 'skipped')].filter(Boolean).join(' · ');
}
