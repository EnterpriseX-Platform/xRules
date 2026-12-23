// Which reasons can a script raise? Certain only where every value it gives to reasons is a plain text written in it, in a form that is easy to
// follow: an object or a variable that is returned, a list that texts are pushed to. Anything else (a code that is put together or passed on, a
// result that is copied from somewhere) may be any reason of the project. Read, never run; what is not understood counts as not certain.

/** A plain text stands as TEXT, one that is put together or holds an escape as MIXED: what is in a text is no code. */
const TEXT = '\u0001', MIXED = '\u0002';
const bare = (code: string) => code.replace(/(?<=[{,]\s*)(["'])(\w+)\1(?=\s*:)|(["'])(?:\\.|(?!\3)[^\\\n])*\3|`(?:\\.|[^\\`])*`/g, (m, _q, key) => key ?? (m.includes('\\') || (m[0] === '`' && m.includes('${')) ? MIXED : TEXT));
const OPEN = '([{', CLOSE = ')]}';
/** The place after the bracket that closes the one at i. */
function closing(t: string, i: number): number { let deep = 0; for (; i < t.length; i++) { if (OPEN.includes(t[i])) deep++; else if (CLOSE.includes(t[i]) && !--deep) return i + 1; } return -1; }
/** The parts between these signs, outside all brackets. */
function parts(t: string, sign: string): string[] { const out: string[] = []; let from = 0; for (let i = 0; i < t.length; i++) { if (OPEN.includes(t[i])) { const e = closing(t, i); if (e < 0) return [t]; i = e - 1; } else if (t[i] === sign) { out.push(t.slice(from, i)); from = i + 1; } } out.push(t.slice(from)); return out; }
const wrapped = (e: string, open: string) => e[0] === open && closing(e, 0) === e.length;
/** The expression that starts here, to the end of its statement. */
function expression(t: string, from: number): string {
  let i = from; for (; i < t.length; i++) { if (OPEN.includes(t[i])) { const e = closing(t, i); if (e < 0) return MIXED; i = e - 1; continue; } if (t[i] === ';' || CLOSE.includes(t[i])) break;
    // the end of a line ends it, unless one of the two lines goes on
    if (t[i] === '\n' && !/[=+\-*/%<>&|?:,.(!]\s*$/.test(t.slice(from, i)) && !/^\s*[+\-*/%<>=&|?:,.([]/.test(t.slice(i))) { if (t.slice(from, i).trim() || /\breturn[^\S\n]*$/.test(t.slice(0, from))) break; } }
  return t.slice(from, i).trim();
}
/** The two sides of "a ? x : y"; null = it is none. */
function sides(e: string): [string, string] | null { const q = parts(e.replace(/\?\./g, '..').replace(/\?\?/g, MIXED), '?'); if (q.length < 2) return null; const rest = e.slice(q[0].length + 1), c = parts(rest, ':'); return q.length === 2 && c.length === 2 ? [c[0], c[1]] : null; }

/** Where the bodies of the functions in a script begin and end. */
function functionsIn(t: string): [number, number][] {
  const out: [number, number][] = [];
  for (let i = t.indexOf('{'); i >= 0; i = t.indexOf('{', i + 1)) {
    let k = i - 1; while (k >= 0 && /\s/.test(t[k])) k--; let is = t[k] === '>' && t[k - 1] === '=';
    if (t[k] === ')') { let deep = 0; for (; k >= 0; k--) if (CLOSE.includes(t[k])) deep++; else if (OPEN.includes(t[k]) && !--deep) break; is = !/\b(if|for|while|switch|catch|await)\s*$/.test(t.slice(Math.max(0, k - 12), k)); }
    if (is) { const e = closing(t, i); out.push([i, e < 0 ? t.length : e]); }
  }
  return out;
}

/** Every reason this script can raise stands in it as a plain text. code: without its comments. */
export function raisesNamedOnly(code: string): boolean { let v = told.get(code); if (v === undefined) { if (told.size > 500) told.clear(); told.set(code, v = work(code)); } return v; }
const told = new Map<string, boolean>();
function work(code: string): boolean {
  const t = bare(code); if (/["'`\\]|\b(toJSON|__proto__|eval|Function|with|arguments)\b/.test(t) || /[=(,:;!&|?{}[\n]\s*\/(?![/*])[^\n/]*["'`]/.test(code)) return false;
  const seen = new Map<string, boolean>(); const functions = functionsIn(t), inFunction = (i: number) => functions.some(([a, b]) => a < i && i < b);
  const text = (e: string): boolean => { e = e.trim(); if (!e || e === TEXT) return true; if (wrapped(e, '(')) return text(e.slice(1, -1)); const s = sides(e); if (s) return s.every(text); return !/[|?]/.test(e) && /&&\s*\u0001$/.test(e); };
  /** A list with nothing in it but plain texts. */
  const list = (e: string): boolean => {
    e = e.trim().replace(/\.filter\(\s*Boolean\s*\)$/, ''); if (/^(null|undefined)?$/.test(e)) return true; if (wrapped(e, '(')) return list(e.slice(1, -1));
    if (wrapped(e, '[')) return parts(e.slice(1, -1), ',').every(text); const s = sides(e); return s ? s.every(list) : /^[A-Za-z_$][\w$]*$/.test(e) && name(e, 'list');
  };
  const field = (f: string): boolean => { f = f.trim(); if (!f) return true; const m = /^(\w+)\s*(?::([\s\S]*))?$/.exec(f); return !!m && m[1] !== 'lines' && (m[1] !== 'reasons' || (m[2] === undefined ? name('reasons', 'list') : list(m[2]))); };
  /** An answer whose reasons, if it has any, are such a list. What a called rule gives back is judged with that rule. */
  const answer = (e: string): boolean => {
    e = e.trim().replace(/^await\s+/, ''); if (/^(null|undefined|true|false|\d[\d.]*|\u0001)?$/.test(e)) return true; if (wrapped(e, '(')) return answer(e.slice(1, -1));
    if (wrapped(e, '{')) return parts(e.slice(1, -1), ',').every(field); if (/^DR\s*\.\s*solve\s*\(/.test(e)) return closing(e, e.indexOf('(')) === e.length;
    const s = sides(e); return s ? s.every(answer) : /^[A-Za-z_$][\w$]*$/.test(e) && name(e, 'answer');
  };
  /** A variable: wherever it stands it is given such a value, added to, or only looked at. */
  function name(x: string, as: 'list' | 'answer'): boolean {
    const key = `${as} ${x}`; const was = seen.get(key); if (was !== undefined) return was; seen.set(key, true);
    const good = as === 'list' ? list : answer; let made = false;
    const push = (rest: string) => { const at = /^\s*\.\s*push\s*\(/.exec(rest); if (!at) return false; const e = closing(rest, at[0].length - 1); return e > 0 && parts(rest.slice(at[0].length, e - 1), ',').every(text); };
    const looked = (rest: string) => /^\s*\.\s*(length|includes|indexOf|join)\b(?!\s*=[^=])/.test(rest);
    const at = (i: number): boolean => {
      const before = t.slice(Math.max(0, i - 40), i), rest = t.slice(i + x.length); if (/(^|[^.])\.\s*$/.test(before)) return true;                                     // a field of something else
      const own = /\b(const|let|var)\s+$/.test(before); if (own) made = true; if (own && /^\s*[;\n]/.test(rest)) return true;
      const given = /^\s*=(?![=>])/.exec(rest); if (given) { const e = parts(expression(t, i + x.length + given[0].length), ','); return (e.length === 1 || own) && good(e[0]); }
      if (own) return false; if (as === 'list' && (push(rest) || looked(rest))) return true;
      if (as === 'answer') { const f = /^\s*\.\s*(\w+)/.exec(rest); if (f) { if (f[1] === 'lines') return false; if (f[1] !== 'reasons') return true; const r = rest.slice(f[0].length); const g = /^\s*=(?![=>])/.exec(r); return g ? list(expression(t, i + x.length + f[0].length + g[0].length)) : push(r) || looked(r); } }
      const ends = /^[^\S\n]*(;|\}|\n|$)/.test(rest); if (ends && /\breturn\s+$/.test(before)) return !inFunction(i); const to = as === 'list' && ends && /([\w$]+)\s*\.\s*reasons\s*=\s*$/.exec(before); if (to) return name(to[1], 'answer');
      // a field of an object that is written out, not of one that is taken apart
      const f = as === 'list' && /(^|[{,]\s*|\breasons\s*:\s*)$/.exec(before) && /^\s*[,}]/.test(rest); return !!f && written(i);
    };
    let ok = true; for (const m of t.matchAll(new RegExp(`(?<![\\w$])${x.replace(/\$/g, '\\$')}(?![\\w$])`, 'g'))) { if (/^\s*:(?!:)/.test(t.slice(m.index! + x.length)) && /[{,]\s*$/.test(t.slice(Math.max(0, m.index! - 20), m.index))) continue; if (!at(m.index!)) { ok = false; break; } }
    ok = ok && made; seen.set(key, ok); return ok;
  }
  /** Is the innermost bracket around this place an object that is returned, or kept in a variable that is such an answer: not a pattern on the left of "=", nor the arguments of a call. */
  function written(i: number): boolean {
    let deep = 0; for (let k = i - 1; k >= 0; k--) { if (CLOSE.includes(t[k])) { deep++; continue; } if (!OPEN.includes(t[k]) || deep-- > 0) continue;
      const m = t[k] === '{' && /(?:\breturn|([\w$]+)\s*=)\s*\(?\s*$/.exec(t.slice(Math.max(0, k - 60), k)); if (!m || /^\s*=(?!=)/.test(t.slice(closing(t, k)))) return false; return m[1] ? name(m[1], 'answer') : !inFunction(k); }
    return false;
  }

  // the answers of the script itself; what a function in it gives back only matters where it is used
  for (const m of t.matchAll(/(?<![\w$.])return(?![\w$])/g)) if (!inFunction(m.index!) && !answer(expression(t, m.index! + 6))) return false;
  return true;
}
