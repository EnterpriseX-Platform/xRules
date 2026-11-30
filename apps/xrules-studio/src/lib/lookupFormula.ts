// A calculation that is really a lookup: IF chains on one or two words that hand back fixed values
// (score points, minimum income by band, multipliers). Read as a table (bands × result); each value keeps where it
// sits in the formula, so a table edit is written back into the same formula and nothing else changes.

export type Spot = { text: string; start: number; end: number };
export type Cond = { op: string; value: Spot };
export type LookupRow = { conds: (Cond | null)[]; result: Spot };
export type Lookup = { words: string[]; rows: LookupRow[]; first?: boolean };

type Node = { kind: 'if'; word: string; op: string; value: Spot; then: Node; else: Node } | { kind: 'const'; v: Spot };

const CONST = /^(-?\d+(?:\.\d+)?|"[^"]*"|'[^']*'|true|false)$/i;

function parse(src: string, from: number, to: number): Node | null {
  let a = from, b = to;
  while (a < b && /\s/.test(src[a])) a++;
  while (b > a && /\s/.test(src[b - 1])) b--;
  const s = src.slice(a, b);
  if (CONST.test(s)) return { kind: 'const', v: { text: s, start: a, end: b } };
  const m = s.match(/^if\s*\(/i);
  if (!m || s[s.length - 1] !== ')') return null;
  const parts: [number, number][] = []; let d = 0, q = '', start = a + m[0].length;
  for (let i = start; i < b; i++) {
    const c = src[i];
    if (q) { if (c === q && src[i - 1] !== '\\') q = ''; continue; }
    if (c === '"' || c === "'") { q = c; continue; }
    if (c === '(') d++;
    else if (c === ')') { if (d === 0) { if (i !== b - 1) return null; parts.push([start, i]); break; } d--; }
    else if (c === ',' && d === 0) { parts.push([start, i]); start = i + 1; }
  }
  if (parts.length !== 3) return null;
  const cs = src.slice(parts[0][0], parts[0][1]);
  const cm = cs.match(/^(\s*)([A-Za-z_][\w.]*)(\s*)(>=|<=|!=|==|=|>|<|≥|≤)(\s*)(-?\d+(?:\.\d+)?|"[^"]*"|'[^']*')\s*$/);
  if (!cm) return null;
  const vStart = parts[0][0] + cm[1].length + cm[2].length + cm[3].length + cm[4].length + cm[5].length;
  const then = parse(src, parts[1][0], parts[1][1]); const els = parse(src, parts[2][0], parts[2][1]);
  if (!then || !els) return null;
  return { kind: 'if', word: cm[2], op: cm[4], value: { text: cm[6], start: vStart, end: vStart + cm[6].length }, then, else: els };
}

/** The steps of a chain on one word: each condition with what it leads to, then what is left. */
function chain(n: Node): { word: string; steps: { cond: Cond; to: Node }[]; rest: Node } | null {
  if (n.kind !== 'if') return null;
  const word = n.word; const steps: { cond: Cond; to: Node }[] = []; let cur: Node = n;
  while (cur.kind === 'if' && cur.word === word) { steps.push({ cond: { op: cur.op, value: cur.value }, to: cur.then }); cur = cur.else; }
  return { word, steps, rest: cur };
}

/** The formula as a lookup table, or null when it is not one. */
export function asLookup(expr: string): Lookup | null {
  const src = String(expr ?? '');
  const root = parse(src, 0, src.length);
  const top = root && chain(root); if (!top) return null;
  return nested(top) || firstMatch(root!);
}

const isFlag = (rows: LookupRow[]) => rows.length === 2 && new Set(rows.map(r => r.result.text)).size === 2 && rows.every(r => r.result.text === '1' || r.result.text === '0');

/** IF chains whose conditions may move from word to word (first matching line wins): one column per word. */
function firstMatch(root: Node): Lookup | null {
  const steps: { word: string; cond: Cond; to: Spot }[] = []; let cur: Node = root;
  while (cur.kind === 'if') { if (cur.then.kind !== 'const') return null; steps.push({ word: cur.word, cond: { op: cur.op, value: cur.value }, to: cur.then.v }); cur = cur.else; }
  const words = Array.from(new Set(steps.map(x => x.word)));
  if (words.length > 3 || steps.length + 1 < 3) return null;
  const rows: LookupRow[] = [...steps.map(x => ({ conds: words.map(w => (w === x.word ? x.cond : null)), result: x.to })), { conds: words.map(() => null), result: (cur as any).v }];
  return { words, rows, first: true };
}

function nested(top: NonNullable<ReturnType<typeof chain>>): Lookup | null {
  const outer = [...top.steps.map(s => ({ cond: s.cond as Cond | null, to: s.to })), { cond: null, to: top.rest }];
  let inner: string | null = null;
  const rows: LookupRow[] = [];
  for (const o of outer) {
    if (o.to.kind === 'const') { rows.push({ conds: [o.cond, null], result: o.to.v }); continue; }
    const c = chain(o.to); if (!c || c.word === top.word || (inner && c.word !== inner) || c.rest.kind !== 'const' || c.steps.some(x => x.to.kind !== 'const')) return null;
    inner = c.word;
    c.steps.forEach(x => rows.push({ conds: [o.cond, x.cond], result: (x.to as any).v }));
    rows.push({ conds: [o.cond, null], result: c.rest.v });
  }
  if (!inner && (rows.length < 2 || isFlag(rows))) return null; // a yes/no flag is a plain condition, not a lookup
  return { words: inner ? [top.word, inner] : [top.word], rows: inner ? rows : rows.map(r => ({ conds: [r.conds[0]], result: r.result })) };
}

/** The formula with some values replaced (by where they sit). */
export function editLookup(expr: string, edits: { spot: Spot; text: string }[]): string {
  let out = String(expr ?? '');
  [...edits].sort((a, b) => b.spot.start - a.spot.start).forEach(e => { out = out.slice(0, e.spot.start) + e.text + out.slice(e.spot.end); });
  return out;
}

const OP: Record<string, string> = { '>=': '≥', '<=': '≤', '!=': '≠', '==': '=', '=': '=', '>': '>', '<': '<', '≥': '≥', '≤': '≤' };
export const opWord = (op: string) => OP[op] || op;
/** A value as shown: quotes dropped, numbers grouped. */
export const showSpot = (t: string) => /^["']/.test(t) ? t.slice(1, -1) : /^-?\d+(\.\d+)?$/.test(t) ? Number(t).toLocaleString('en-US', { maximumFractionDigits: 6 }) : t;
/** What is typed back into the formula: same kind as what was there. */
export const toSpot = (typed: string, was: string) => { const v = typed.trim().replace(/,/g, ''); return /^["']/.test(was) ? `"${typed.replace(/"/g, '')}"` : /^-?\d+(\.\d+)?$/.test(v) ? v : /^(true|false)$/i.test(v) && /^(true|false)$/i.test(was) ? v.toLowerCase() : was; };
