// Training settings checked in the form with the limits the ML catalogue gives (the API checks the same ones again).
export type Spec = { type: 'int' | 'float' | string; min?: number; max?: number; default?: number };

const NUM = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;

/** What to enter instead, or null when the value is fine. */
export function settingError(v: unknown, spec: Spec): string | null {
  const s = typeof v === 'number' ? String(v) : typeof v === 'string' ? v.trim() : '';
  const x = NUM.test(s) ? Number(s) : NaN;
  const whole = spec.type === 'int';
  if (Number.isFinite(x) && (spec.min === undefined || x >= spec.min) && (spec.max === undefined || x <= spec.max) && (!whole || Number.isInteger(x))) return null;
  const span = spec.min !== undefined && spec.max !== undefined ? ` from ${spec.min} to ${spec.max}` : spec.min !== undefined ? `, ${spec.min} or more` : '';
  return `Enter a ${whole ? 'whole ' : ''}number${span}`;
}

/** The values to try, written as { "max_depth": [3, 6, 10] }. Empty text = no search. */
export function parseSearch(text: string, params: Record<string, Spec>, algorithm: string): { values: Record<string, number[]> | null; error: string | null } {
  const bad = (error: string) => ({ values: null, error });
  if (!text.trim()) return { values: null, error: null };
  const first = Object.keys(params)[0];
  const sample = `{ "${first}": [${params[first]?.default ?? 1}] }`;
  let g: any;
  try { g = JSON.parse(text); } catch { return bad(`Not readable; write it like ${sample}`); }
  if (!g || typeof g !== 'object' || Array.isArray(g)) return bad(`Not readable; write it like ${sample}`);
  for (const [k, vs] of Object.entries<any>(g)) {
    if (!params[k]) return bad(`${algorithm} has no parameter ${k}`);
    if (!Array.isArray(vs) || !vs.length) return bad(`${k} needs a list of values, e.g. [${params[k].default ?? 1}]`);
    for (const v of vs) { const e = settingError(v, params[k]); if (e) return bad(`${k}: ${e[0].toLowerCase()}${e.slice(1)} (got ${JSON.stringify(v)})`); }
  }
  return { values: Object.keys(g).length ? g : null, error: null };
}
