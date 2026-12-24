// Expressions written by users (formula lines, flow conditions and transforms) are read by the reader below into a
// tree of small functions and worked out here. No JavaScript is ever made from their text, so an expression can do
// only what this file spells out: values, names of its scope, operators, functions on the lists below, and arrow
// functions with one expression. Fields are read only when they are the value's own.
import { Script, createContext } from 'node:vm';

type Env = { s: any; v: any[] };                    // the scope, and the values of the arrow functions around
type Ex = (e: Env) => any;
type Part = { ex: Ex; spread?: boolean };
type Tok = { t: 'num' | 'str' | 'name' | 'op' | 'tpl' | 're' | 'end'; v: any; at: number; close?: number };
/** Read once, run many times with other scopes. Throws a SyntaxError when the text is not an allowed expression. */
export type Read = (scope: any, timeoutMs?: number) => any;

const own = (o: any, k: PropertyKey) => Object.prototype.hasOwnProperty.call(o, k);
const NEVER = new Set(['constructor', 'prototype', '__proto__']);
const refuse = (what: string) => new SyntaxError(`${what} can't be used in an expression`);

// ---- limits of one run: the size of what it makes, and time for the parts that can take long
const MAX_SIZE = 10_000_000;
let made = 0, calls = 0, since = 0, limitMs = 1000;
const charge = (n: number) => { if ((made += n > 0 ? n : 0) > MAX_SIZE) throw new RangeError('The expression makes a value that is too large'); };
const sized = (v: any) => { if (typeof v === 'string' || Array.isArray(v)) charge(v.length); return v; };
const tooLong = () => new Error(`Script execution timed out after ${limitMs}ms`);
const tick = () => { if ((++calls & 1023) === 0) { const now = Date.now(); if (!since) since = now; else if (now - since > limitMs) throw tooLong(); } };
// a pattern can take forever on a short text and cannot be counted: vm only lends its clock here, the code run is ours
const box: any = Object.create(null); const clock = createContext(box); const go = new Script('f()');
function timed<T>(f: () => T): T { const before = box.f; box.f = f; try { return go.runInContext(clock, { timeout: limitMs, displayErrors: false }); } finally { box.f = before; } }

// ---- what may be called
const pick = (o: any, names: string) => Object.assign(Object.create(null), Object.fromEntries(names.split(' ').map(n => [n, o[n]])));
const MATH = Object.assign(Object.create(null), Object.fromEntries(Object.getOwnPropertyNames(Math).map(n => [n, (Math as any)[n]])));
const STATIC = new Map<any, any>([
  [Math, MATH],
  [JSON, { __proto__: null, parse: JSON.parse, stringify: (...a: any[]) => sized((JSON.stringify as any)(...a)) }],
  [Number, pick(Number, 'isInteger isFinite isNaN isSafeInteger parseFloat parseInt EPSILON MAX_SAFE_INTEGER MIN_SAFE_INTEGER MAX_VALUE MIN_VALUE POSITIVE_INFINITY NEGATIVE_INFINITY')],
  [String, pick(String, 'fromCharCode fromCodePoint')],
  [Object, { ...pick(Object, 'keys values entries fromEntries is'), hasOwn: own, assign: (...a: any[]) => Object.assign({}, ...a) }],   // never into a shared object
  [Array, { __proto__: null, isArray: Array.isArray, of: (...a: any[]) => a, from: (x: any, f?: any) => { charge(Number(x?.length) || 0); return Array.from(x, ...(f ? [f] : []) as [any]); } }],
  [Date, pick(Date, 'now parse UTC')],
]);
const NAMES: Record<string, any> = Object.assign(Object.create(null), { undefined: undefined, NaN, Infinity, Math, JSON, Number, String, Boolean, Object, Array, Date, parseInt, parseFloat, isNaN, isFinite, encodeURIComponent, decodeURIComponent });
const flat = (a: any[], d: number, out: any[] = []): any[] => { for (const x of a) if (Array.isArray(x) && d >= 1) flat(x, d - 1, out); else { charge(1); out.push(x); } return out; };
const joined = (a: any[], sep = ',') => { for (const x of a) charge(sep.length + (typeof x === 'string' ? x.length : 1)); return a.join(sep); };
const pad = (m: 'padStart' | 'padEnd') => (s: string, n: any, f?: any) => { charge(Number(n) || 0); return s[m](n, f); };
/** The listed methods, taken from the built-in type itself: a field of the value never stands in for one. */
const methods = (proto: any, names: string, more: Record<string, any> = {}) => {
  const t: Record<string, (self: any, ...a: any[]) => any> = Object.create(null);
  for (const n of names.split(' ')) if (typeof proto[n] === 'function') { const f = proto[n]; t[n] = (self, ...a) => sized(f.apply(self, a)); }
  return Object.assign(t, more);
};
const TEXT = methods(String.prototype, 'at charAt charCodeAt codePointAt concat endsWith includes indexOf lastIndexOf localeCompare match normalize replace replaceAll search slice split startsWith substr substring toLocaleLowerCase toLocaleUpperCase toLowerCase toString toUpperCase trim trimEnd trimStart valueOf', {
  repeat: (s: string, n: any) => { charge(s.length * (Number(n) || 0)); return s.repeat(n); }, padStart: pad('padStart'), padEnd: pad('padEnd'), matchAll: (s: string, r: any) => sized([...s.matchAll(r)]),
});
const LIST = methods(Array.prototype, 'at concat entries every filter find findIndex findLast findLastIndex forEach includes indexOf keys lastIndexOf map reduce reduceRight reverse slice some sort toReversed toSorted values', {
  join: (a: any[], sep?: any) => joined(a, sep === undefined ? ',' : String(sep)), toString: (a: any[]) => joined(a),
  flat: (a: any[], d: any = 1) => flat(a, Number(d) || 0), flatMap: (a: any[], f: any) => flat(a.map(f), 1),
});
const NUM = methods(Number.prototype, 'toExponential toFixed toLocaleString toPrecision toString valueOf');
const BOOL = methods(Boolean.prototype, 'toString valueOf');
const DATE = methods(Date.prototype, Object.getOwnPropertyNames(Date.prototype).filter(n => /^(get|set|to)[A-Z]|^valueOf$/.test(n)).join(' '));
const PATTERN = methods(RegExp.prototype, 'test exec');
const PLAIN = { __proto__: null, hasOwnProperty: own } as any;
const USES_PATTERN = new Set(['match', 'matchAll', 'search']);
/** A pattern without repeated groups on a short text ends soon, whatever it is; starting the clock costs more than it. */
const repeats = new Map<string, number>();
function soon(r: RegExp, text: any): boolean {
  let n = repeats.get(r.source);
  if (n === undefined) { n = /\)[*+{]|\\[1-9k]/.test(r.source) ? Infinity : (r.source.match(/[*+{]/g) || []).length; if (repeats.size > 5_000) repeats.clear(); repeats.set(r.source, n); }
  return typeof text === 'string' && (text.length + 1) ** (n + 1) <= 1e8;
}

// Functions that may be called: the ones above, arrow functions of the expression, and the calculation functions the
// scope brings (arrow functions of this program). Any other built-in function found in the data is refused.
const FINE = new WeakSet<any>([Number, String, Boolean, parseInt, parseFloat, isNaN, isFinite, encodeURIComponent, decodeURIComponent, ...Array.from(STATIC.values()).flatMap(t => Object.values(t)).filter(f => typeof f === 'function')] as any[]);
const OURS = Symbol('arrow function of an expression');   // a mark is cheaper than a WeakSet entry for each one made
const fine = (f: any): boolean => {
  if (typeof f === 'function' && (f[OURS] === true || FINE.has(f))) return true;
  if (typeof f !== 'function' || own(f, 'prototype') || /\{\s*\[native code\]\s*\}\s*$/.test(Function.prototype.toString.call(f))) return false;
  FINE.add(f); return true;
};
/** A value on its way through the expression: no function that may not be called, none of the shared built-in objects. */
const val = (v: any, name = 'This function') => {
  if (typeof v === 'function' ? !fine(v) : v === Math || v === JSON) throw new TypeError(`${name} can't be used as a value in an expression`);
  return v;
};
const keyOf = (k: any): string | number => {
  if (typeof k === 'number') return k;
  const s = String(k); if (NEVER.has(s)) throw refuse(`"${s}"`); return s;
};
function read(o: any, k: string | number): any {
  if (o === null || o === undefined) throw new TypeError(`Cannot read properties of ${o} (reading '${k}')`);
  const t = typeof o === 'function' || o === Math || o === JSON ? STATIC.get(o) : undefined;
  if (t) return own(t, k) ? t[k] : undefined;
  if (typeof o === 'function') throw refuse('A field of a function');
  return own(o, k) ? val(o[k]) : undefined;
}
function call(o: any, k: string | number, args: any[], text: string): any {
  if (o === null || o === undefined) throw new TypeError(`Cannot read properties of ${o} (reading '${k}')`);
  const st = typeof o === 'function' || o === Math || o === JSON ? STATIC.get(o) : undefined;
  if (st) { if (own(st, k) && typeof st[k] === 'function') return st[k](...args); throw new TypeError(`${text} is not a function`); }
  const list = typeof o === 'string' ? TEXT : Array.isArray(o) ? LIST : typeof o === 'number' ? NUM : typeof o === 'boolean' ? BOOL : o instanceof Date ? DATE : o instanceof RegExp ? PATTERN : typeof o === 'object' ? PLAIN : null;
  if (list && k in list) {
    const pattern = o instanceof RegExp ? o : args[0] instanceof RegExp ? args[0] : null;
    const slow = pattern ? !soon(pattern, pattern === o ? args[0] : o) : typeof o === 'string' && USES_PATTERN.has(String(k));
    return slow ? timed(() => list[k](o, ...args)) : list[k](o, ...args);
  }
  if (typeof o === 'object' && own(o, k) && fine(o[k])) return o[k](...args);
  throw new TypeError(`${text} is not a function`);
}
const run = (f: any, args: any[], text: string) => { if (!fine(f)) throw new TypeError(`${text} is not a function`); return f(...args); };

// ---- reading the text
const SPACE = /(?:\s+|\/\*[^]*?\*\/|\/\/[^\n]*)*/y;
const NUMBER = /0[xX][\da-fA-F]+|0[bB][01]+|0[oO][0-7]+|(?:\d[\d_]*\.?[\d_]*|\.\d[\d_]*)(?:[eE][+-]?\d+)?/y;
const NAME = /[\p{ID_Start}$_][\p{ID_Continue}$\u200c\u200d]*/uy;
const TEXTS = /"(?:[^"\\\n\r]|\\[^])*"|'(?:[^'\\\n\r]|\\[^])*'/y;
const REGEX = /\/((?:[^\/\\\[\n]|\\.|\[(?:[^\]\\\n]|\\.)*\])+)\/([a-z]*)/y;
const OPS = />>>|\.\.\.|===|!==|\*\*|=>|==|!=|<=|>=|&&|\|\||\?\?|\?\.(?!\d)|<<|>>|\+\+|--|[-+*\/%<>!~&|^?:,.()[\]{}=;]/y;
const WORDS = new Set('this new function class import export return var let const if else for while do switch case break continue throw try catch finally delete void in instanceof typeof yield await async super with debugger enum null true false'.split(' '));
const ESC: Record<string, string> = { n: '\n', t: '\t', r: '\r', b: '\b', v: '\v', f: '\f', 0: '\0' };
const unescape = (s: string) => (s.includes('\\') ? s.replace(/\\(?:u\{([\da-fA-F]+)\}|u([\da-fA-F]{4})|x([\da-fA-F]{2})|(\r\n|[^]))/g, (_m, a, b, c, d) => {
  if (a || b || c) return String.fromCodePoint(parseInt(a || b || c, 16));
  if (/[ux1-9]/.test(d)) throw new SyntaxError('Invalid or unexpected token');
  return /[\r\n\u2028\u2029]/.test(d) ? '' : ESC[d] ?? d;
}) : s);
const number = (s: string) => { if (/__|_$|_\.|\._|^0_/.test(s)) throw new SyntaxError('Numeric separators are not allowed here'); const p = s.replace(/_/g, ''); return /^0[0-7]+$/.test(p) ? parseInt(p, 8) : Number(p); };

/** The tokens from `i`; inside a template text it stops at the bracket that closes the value. */
function tokens(src: string, i: number, inText = false): { toks: Tok[]; i: number } {
  const toks: Tok[] = []; const open: number[] = [];
  const at = (re: RegExp) => { re.lastIndex = i; const m = re.exec(src); if (m) i = re.lastIndex; return m; };
  const add = (t: Tok['t'], v: any, from: number) => toks.push({ t, v, at: from });
  for (;;) {
    at(SPACE); const from = i; const c = src[i];
    if (c === undefined) { if (inText) throw new SyntaxError('Unterminated template literal'); break; }
    if (inText && c === '}' && !open.length) { i++; break; }
    if (/\d/.test(c) || (c === '.' && /\d/.test(src[i + 1] ?? ''))) {
      const n = at(NUMBER)![0]; NAME.lastIndex = i;
      if (/\d/.test(src[i] ?? '') || NAME.test(src)) throw new SyntaxError('Invalid or unexpected token');
      add('num', number(n), from); continue;
    }
    if (c === '"' || c === "'") { const m = at(TEXTS); if (!m) throw new SyntaxError('Invalid or unexpected token'); add('str', unescape(m[0].slice(1, -1)), from); continue; }
    if (c === '`') {
      const texts: string[] = [], values: Tok[][] = []; let s = ''; i++;
      for (;;) {
        const x = src[i];
        if (x === undefined) throw new SyntaxError('Unterminated template literal');
        if (x === '`') { i++; break; }
        if (x === '\\') { s += src.slice(i, i + 2); i += 2; continue; }
        if (x === '$' && src[i + 1] === '{') { texts.push(unescape(s)); s = ''; const r = tokens(src, i + 2, true); values.push(r.toks); i = r.i; continue; }
        s += x; i++;
      }
      texts.push(unescape(s)); add('tpl', { texts, values }, from); continue;
    }
    const name = at(NAME); if (name) { add('name', name[0], from); continue; }
    if (c === '/') {
      const p = toks[toks.length - 1];
      if (!p || (p.t === 'op' && !/^[)\]}]$/.test(p.v)) || (p.t === 'name' && (p.v === 'typeof' || p.v === 'in'))) {
        const m = at(REGEX); if (!m) throw new SyntaxError('Invalid regular expression: missing /'); add('re', new RegExp(m[1], m[2]), from); continue;
      }
    }
    const op = at(OPS); if (!op) throw new SyntaxError('Invalid or unexpected token');
    if (/^[([{]$/.test(op[0])) open.push(toks.length);
    else if (/^[)\]}]$/.test(op[0])) { const o = open.pop(); if (o === undefined || '([{'.indexOf(toks[o].v) !== ')]}'.indexOf(op[0])) throw new SyntaxError(`Unexpected token '${op[0]}'`); toks[o].close = toks.length; }
    add('op', op[0], from);
  }
  if (open.length) throw new SyntaxError(inText ? `Unexpected token '}'` : 'Unexpected end of input');
  add('end', '', i); return { toks, i };
}

const add = (a: any, b: any) => { const v = a + b; if (typeof v === 'string' && v.length > 1000) charge(v.length); return v; };
/** "-" where a side is no number: business formulas bring __minus (table-eval.ts DATE_FUNCS), which counts days between two dates. Other expressions keep JavaScript's meaning. */
const minus = (s: any, x: any, y: any) => (own(s, '__minus') && fine(s.__minus) ? s.__minus(x, y) : x - y);
// operator → how tightly it binds, and what it does
const BINARY: Record<string, [number, (a: Ex, b: Ex) => Ex]> = Object.assign(Object.create(null), {
  '??': [1, (a: Ex, b: Ex) => (e: Env) => a(e) ?? b(e)], '||': [2, (a: Ex, b: Ex) => (e: Env) => a(e) || b(e)], '&&': [3, (a: Ex, b: Ex) => (e: Env) => a(e) && b(e)],
  '|': [4, (a: Ex, b: Ex) => (e: Env) => a(e) | b(e)], '^': [5, (a: Ex, b: Ex) => (e: Env) => a(e) ^ b(e)], '&': [6, (a: Ex, b: Ex) => (e: Env) => a(e) & b(e)],
  '==': [7, (a: Ex, b: Ex) => (e: Env) => a(e) == b(e)], '!=': [7, (a: Ex, b: Ex) => (e: Env) => a(e) != b(e)], '===': [7, (a: Ex, b: Ex) => (e: Env) => a(e) === b(e)], '!==': [7, (a: Ex, b: Ex) => (e: Env) => a(e) !== b(e)],
  '<': [8, (a: Ex, b: Ex) => (e: Env) => a(e) < b(e)], '>': [8, (a: Ex, b: Ex) => (e: Env) => a(e) > b(e)], '<=': [8, (a: Ex, b: Ex) => (e: Env) => a(e) <= b(e)], '>=': [8, (a: Ex, b: Ex) => (e: Env) => a(e) >= b(e)],
  in: [8, (a: Ex, b: Ex) => (e: Env) => { const k = keyOf(a(e)), o = b(e); if (!o || typeof o !== 'object') throw new TypeError(`Cannot use 'in' operator to search for '${k}' in ${o}`); return own(o, k); }],
  '<<': [9, (a: Ex, b: Ex) => (e: Env) => a(e) << b(e)], '>>': [9, (a: Ex, b: Ex) => (e: Env) => a(e) >> b(e)], '>>>': [9, (a: Ex, b: Ex) => (e: Env) => a(e) >>> b(e)],
  '+': [10, (a: Ex, b: Ex) => (e: Env) => add(a(e), b(e))], '-': [10, (a: Ex, b: Ex) => (e: Env) => { const x = a(e), y = b(e); return typeof x === 'number' && typeof y === 'number' ? x - y : minus(e.s, x, y); }],
  '*': [11, (a: Ex, b: Ex) => (e: Env) => a(e) * b(e)], '/': [11, (a: Ex, b: Ex) => (e: Env) => a(e) / b(e)], '%': [11, (a: Ex, b: Ex) => (e: Env) => a(e) % b(e)],
});
const UNARY: Record<string, (a: Ex) => Ex> = Object.assign(Object.create(null), {
  '-': (a: Ex) => (e: Env) => -a(e), '+': (a: Ex) => (e: Env) => +a(e), '!': (a: Ex) => (e: Env) => !a(e), '~': (a: Ex) => (e: Env) => ~a(e),
});
const list = (parts: Part[]): ((e: Env) => any[]) => {
  if (!parts.some(p => p.spread)) { const xs = parts.map(p => p.ex); return xs.length === 1 ? e => [xs[0](e)] : e => { const out = new Array(xs.length); for (let i = 0; i < xs.length; i++) out[i] = xs[i](e); return out; }; }
  return e => { const out: any[] = []; for (const p of parts) if (p.spread) for (const x of p.ex(e)) { charge(1); out.push(val(x)); } else out.push(p.ex(e)); return out; };
};

function reader(toks: Tok[], around: string[]): Ex {
  let i = 0; let locals = around;
  const is = (v: string) => toks[i].t === 'op' && toks[i].v === v;
  const unexpected = (t = toks[i]) => t.t === 'end' ? new SyntaxError('Unexpected end of input')
    : t.t === 'op' && t.v === '=' ? new SyntaxError("Invalid left-hand side in assignment: an expression can't set a value, use == to compare")
      : t.t === 'name' ? (WORDS.has(t.v) ? refuse(`"${t.v}"`) : new SyntaxError(`Unexpected identifier '${t.v}'`)) : new SyntaxError(t.t === 'op' ? `Unexpected token '${t.v}'` : t.t === 'num' ? 'Unexpected number' : 'Unexpected string');
  const eat = (v: string) => { if (!is(v)) throw unexpected(); i++; };
  const nameHere = () => { const t = toks[i]; if (t.t !== 'name') throw unexpected(); i++; return t.v as string; };
  const fieldName = () => { const n = nameHere(); if (NEVER.has(n)) throw refuse(`"${n}"`); return n; };

  // what an arrow function takes: names, or [a, b] / { a, b: c } of names
  function param(names: string[]): (v: any, out: any[]) => void {
    const local = () => { const n = nameHere(); if (WORDS.has(n)) throw unexpected(toks[i - 1]); names.push(n); };
    if (is('[')) { i++; let n = 0; while (!is(']')) { local(); n++; if (!is(']')) eat(','); } i++; return (v, out) => { const xs = Array.isArray(v) ? v : [...v]; for (let k = 0; k < n; k++) out.push(xs[k]); }; }
    if (is('{')) { i++; const ks: string[] = []; while (!is('}')) { ks.push(fieldName()); if (is(':')) { i++; local(); } else { i--; local(); } if (!is('}')) eat(','); } i++; return (v, out) => { for (const k of ks) out.push(read(v, k)); }; }
    local(); return (v, out) => { out.push(v); };
  }
  function arrow(bracketed: boolean): Ex {
    const names: string[] = [], takes: ((v: any, out: any[]) => void)[] = [];
    if (bracketed) { eat('('); while (!is(')')) { takes.push(param(names)); if (!is(')')) eat(','); } i++; } else takes.push(param(names));
    eat('=>'); if (is('{')) throw refuse('A function with { } (write one expression after =>)');
    const before = locals; locals = [...before, ...names]; const body = assign(); locals = before;
    return e => { const f = (...a: any[]) => { tick(); const v = e.v.slice(); for (let k = 0; k < takes.length; k++) takes[k](a[k], v); return body({ s: e.s, v }); }; (f as any)[OURS] = true; return f; };
  }
  /** One value (what may stand between commas). */
  function assign(): Ex {
    const t = toks[i];
    if (t.t === 'name' && toks[i + 1].v === '=>' && toks[i + 1].t === 'op') return arrow(false);
    if (is('(') && toks[t.close! + 1].t === 'op' && toks[t.close! + 1].v === '=>') return arrow(true);
    const c = binary(0); if (!is('?')) return c;
    i++; const a = assign(); eat(':'); const b = assign(); return e => (c(e) ? a(e) : b(e));
  }
  function binary(min: number): Ex {
    let a = unary();
    for (;;) {
      const t = toks[i]; const b = t.t === 'op' || t.v === 'in' && t.t === 'name' ? BINARY[t.v] : undefined;
      if (!b || b[0] <= min) return a;
      i++; a = b[1](a, binary(b[0]));
    }
  }
  let power = -1;                                    // where a ** b ended: -a ** b has no meaning without brackets
  function unary(): Ex {
    const t = toks[i];
    if (t.t === 'op' && UNARY[t.v]) { i++; const a = unary(); if (power === i) throw new SyntaxError("Unexpected token '**': write brackets around the first value"); return UNARY[t.v](a); }
    if (t.t === 'name' && t.v === 'typeof') {
      i++; const n = toks[i], next = toks[i + 1];
      if (n.t === 'name' && !WORDS.has(n.v) && !locals.includes(n.v) && !(next.t === 'op' && /^(\.|\?\.|\(|\[)$/.test(next.v))) { i++; return e => (own(e.s, n.v) ? typeof e.s[n.v] : typeof NAMES[n.v]); }
      const a = unary(); return e => typeof a(e);
    }
    const a = postfix(); if (!is('**')) return a;
    i++; const b = unary(); power = i; return e => a(e) ** b(e);
  }
  const args = () => list(items(')'));
  function items(end: string): Part[] {
    const out: Part[] = []; i++;
    while (!is(end)) { const spread = is('...'); if (spread) i++; out.push({ ex: assign(), spread }); if (!is(end)) eat(','); }
    i++; return out;
  }
  /** A name as it stands in the scope; `bare` when it is only the thing before a dot (Math.max, Object.keys). */
  function name(n: string, bare: boolean): Ex {
    const at = locals.lastIndexOf(n);
    if (at >= 0) return bare ? e => e.v[at] : e => val(e.v[at], n);
    const known = n in NAMES; const std = NAMES[n];
    const get: Ex = e => { if (own(e.s, n)) return e.s[n]; if (known) return std; throw new ReferenceError(`${n} is not defined`); };
    return bare ? get : e => val(get(e), n);
  }
  function primary(): { ex: Ex; bare?: Ex; text: string } {
    const t = toks[i];
    if (t.t === 'num' || t.t === 'str') { i++; const v = t.v; return { ex: () => v, text: JSON.stringify(v) }; }
    if (t.t === 're') { i++; const r: RegExp = t.v; return { ex: () => new RegExp(r), text: String(r) }; }
    if (t.t === 'tpl') {
      i++; const texts: string[] = t.v.texts; const vs = (t.v.values as Tok[][]).map(x => reader(x, locals));
      return { ex: e => { let s = texts[0]; for (let k = 0; k < vs.length; k++) { const v = vs[k](e); s = add(add(s, Array.isArray(v) ? joined(v) : `${v}`), texts[k + 1]); } return s; }, text: 'text' };
    }
    if (t.t === 'name') {
      if (t.v === 'true' || t.v === 'false' || t.v === 'null') { i++; const v = t.v === 'null' ? null : t.v === 'true'; return { ex: () => v, text: t.v }; }
      if (t.v === 'new') {
        i++; if (toks[i].v !== 'Date' || locals.includes('Date')) throw refuse('"new" (only new Date)');
        i++; const a: (e: Env) => any[] = is('(') ? args() : () => []; return { ex: e => new (Date as any)(...a(e)), text: 'new Date' };
      }
      if (WORDS.has(t.v)) throw unexpected();
      i++; return { ex: name(t.v, false), bare: name(t.v, true), text: t.v };
    }
    if (is('(')) { i++; const ex = sequence(); eat(')'); return { ex, text: '(...)' }; }
    if (is('[')) { const xs = list(items(']')); return { ex: xs, text: '[...]' }; }
    if (is('{')) {
      i++; const parts: ((o: any, e: Env) => any)[] = [];
      while (!is('}')) {
        const k = toks[i];
        if (is('...')) { i++; const a = assign(); parts.push((o, e) => ({ ...o, ...a(e) })); }
        else {
          let key: Ex; i++;
          if (k.t === 'op' && k.v === '[') { const x = assign(); eat(']'); key = e => keyOf(x(e)); }
          else if (k.t === 'name' || k.t === 'str' || k.t === 'num') { const s = keyOf(String(k.v)); key = () => s; }
          else throw unexpected(k);
          if (k.t === 'name' && !is(':')) { if (WORDS.has(k.v)) throw unexpected(k); const v = name(k.v, false); parts.push((o, e) => { o[k.v] = v(e); return o; }); }
          else { eat(':'); const v = assign(); parts.push((o, e) => { const n = key(e); o[n] = v(e); return o; }); }
        }
        if (!is('}')) eat(',');
      }
      i++; return { ex: e => { let o: any = {}; for (const p of parts) o = p(o, e); return o; }, text: '{...}' };
    }
    throw unexpected();
  }
  function postfix(): Ex {
    const p = primary(); let ex = p.ex, base = p.bare || p.ex, text = p.text; let skips = false;
    // a?.b.c: when a is empty the rest of the chain is not read
    const GONE = {}; const link = (f: (o: any, e: Env) => any, from: Ex, maybe: boolean): Ex => (maybe || skips ? e => { const o = from(e); return o === GONE || (maybe && (o === null || o === undefined)) ? GONE : f(o, e); } : e => f(from(e), e));
    for (;;) {
      const t = toks[i]; if (t.t === 'tpl') throw refuse('A tagged text'); if (t.t !== 'op') break;
      const maybe = t.v === '?.'; let next: Ex;
      if (maybe) i++;
      if (is('(')) { const a = args(); const what = text; next = link((o, e) => val(run(o, a(e), what)), base, maybe); text += '(...)'; }
      else {
        let key: Ex;
        if (is('[')) { i++; const x = sequence(); eat(']'); key = e => keyOf(x(e)); text += '[...]'; }
        else if (maybe || is('.')) { if (!maybe) i++; const n = fieldName(); key = () => n; text += `.${n}`; }
        else break;
        const from = base; const again = is('?.') && toks[i + 1].v === '(' && toks[i + 1].t === 'op';
        if (is('(') || again) { if (again) i++; const k = key, a = args(), what = text; next = link((o, e) => { const n = k(e); return again && read(o, n) === undefined && !hasMethod(o, n) ? undefined : val(call(o, n, a(e), what)); }, from, maybe); text += '(...)'; }
        else { const k = key; next = link((o, e) => read(o, k(e) as any), from, maybe); }
      }
      skips ||= maybe; ex = base = next;
    }
    if (!skips) return ex;
    const chain = ex; return e => { const v = chain(e); return v === GONE ? undefined : v; };
  }
  function sequence(): Ex { let a = assign(); while (is(',')) { i++; const first = a, b = assign(); a = e => { first(e); return b(e); }; } return a; }
  const out = sequence(); if (toks[i].t !== 'end') throw unexpected();
  return out;
}
const hasMethod = (o: any, k: any) => (typeof o === 'string' ? k in TEXT : Array.isArray(o) ? k in LIST : typeof o === 'number' ? k in NUM : o instanceof Date ? k in DATE : false);

export function readExpression(text: string): Read {
  const ex = reader(tokens(String(text), 0).toks, []);
  return (scope, timeoutMs = 1000) => { made = calls = since = 0; limitMs = timeoutMs; return ex({ s: scope ?? {}, v: [] }); };
}
