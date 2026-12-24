// Runs an imported strategy design (see strategy-xml.ts for the model) on one applicant.
// The whole runtime is one self-contained function with no imports and no outer references, so the importer can embed
// its source in a Script rule (`(${createStrategyRuntime})()`) and xRules runs the imported logic with no new engine.
// Language covered: assignments to 'paths' (and 'paths'[i]), IF/THEN/ELSE/ENDIF, REPEAT/UNTIL, RETURN, user functions
// with positional parameters, AND/OR/NOT, = <> < > <= >=, INLIST/INCLUDES/EXCLUDES, ISNULL, {…} lists, + - * /, and the
// functions SUBPOP SUBSTRING STRING TOSTRING TONUMERIC TRIM FIND MIN MAX REM ROUNDD ROUNDU ROUNDN TODATE SYSTEMDATE DAYS.
// Flow objects covered: process flows, subroutine flows, subpop / class-set / tree splits, strategy tables (execution
// script with $.control.value), value setting, derived data, policy rule sets, decision setting, merge, scorecards,
// action setters. Whatever the runtime meets and does not know is counted in `unknown` (never thrown), so a run always
// finishes and the mapping report can say what was skipped.
export function createStrategyRuntime() {
  type Tok = { k: string; v: any; line: number };
  // what run() knows by name: the importer checks a file against these lists before anything runs (strategy-check.ts)
  const FUNCTIONS = ['SUBPOP', 'SUBSTRING', 'STRING', 'TOSTRING', 'TONUMERIC', 'TRIM', 'FIND', 'MIN', 'MAX', 'REM', 'ROUNDD', 'ROUNDU', 'ROUNDN', 'TODATE', 'SYSTEMDATE', 'DAYS', 'LENGTH', 'ABS'];
  const STEPS = ['strategytable', 'valuesetting', 'deriveddata', 'policyruleset', 'decisionsetting', 'merge', 'scorecard', 'actionsetter', 'performflow', 'complex', 'perform', 'treesplitoutcome', 'subpop', 'classsetmapping', 'treesplit'];
  const KW = new Set(['IF', 'THEN', 'ELSE', 'ENDIF', 'REPEAT', 'UNTIL', 'RETURN', 'AND', 'OR', 'NOT', 'INLIST', 'INCLUDES', 'EXCLUDES', 'ISNULL', 'WHILE', 'ENDWHILE']);
  function lex(src: string): Tok[] {
    const out: Tok[] = []; let i = 0; let line = 1; const n = src.length;
    while (i < n) {
      const c = src[i];
      if (c === '\n') { line++; i++; continue; }
      if (c === ' ' || c === '\t' || c === '\r') { i++; continue; }
      if (c === '/' && src[i + 1] === '/') { while (i < n && src[i] !== '\n') i++; continue; }
      if (c === '/' && src[i + 1] === '*') { const e = src.indexOf('*/', i + 2); const seg = src.slice(i, e < 0 ? n : e); line += (seg.match(/\n/g) || []).length; i = e < 0 ? n : e + 2; continue; }
      if (c === '"') { let j = i + 1; while (j < n && src[j] !== '"') j++; out.push({ k: 'str', v: src.slice(i + 1, j), line }); i = j + 1; continue; }
      if (c === "'") { let j = i + 1; while (j < n && src[j] !== "'" && src[j] !== '\n') j++; out.push({ k: 'path', v: src.slice(i + 1, j).trim(), line }); i = j + 1; continue; }
      if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] || ''))) { let j = i; while (j < n && /[0-9.]/.test(src[j])) j++; out.push({ k: 'num', v: Number(src.slice(i, j)), line }); i = j; continue; }
      const two = src.slice(i, i + 2);
      if (two === '<>' || two === '<=' || two === '>=' || two === '!=') { out.push({ k: 'op', v: two === '!=' ? '<>' : two, line }); i += 2; continue; }
      if ('=<>+-*/(),{}[]'.includes(c)) { out.push({ k: 'op', v: c, line }); i++; continue; }
      if (/[A-Za-z_$]/.test(c)) {
        let j = i; while (j < n && /[A-Za-z0-9_$.]/.test(src[j])) j++;
        const w = src.slice(i, j); const u = w.toUpperCase();
        out.push(KW.has(u) ? { k: 'kw', v: u, line } : { k: 'id', v: w, line }); i = j; continue;
      }
      i++; // unknown character: skip
    }
    out.push({ k: 'eof', v: null, line: line + 1 });
    return out;
  }

  // ---------- parser → small AST
  function parse(src: string): any[] {
    const t = lex(src); let p = 0;
    const peek = (o = 0) => t[Math.min(p + o, t.length - 1)];
    const is = (k: string, v?: any) => peek().k === k && (v === undefined || peek().v === v);
    const eat = (k: string, v?: any) => { if (is(k, v)) return t[p++]; return null; };
    const STOP = new Set(['ELSE', 'ENDIF', 'UNTIL', 'ENDWHILE']);
    function block(): any[] {
      const out: any[] = [];
      while (!is('eof') && !(peek().k === 'kw' && STOP.has(peek().v))) { const before = p; const s = stmt(); if (s) out.push(s); if (p === before) p++; }
      return out;
    }
    function stmt(): any {
      if (eat('kw', 'IF')) {
        const cond = expr(); eat('kw', 'THEN'); const then = block(); let els: any[] = [];
        if (eat('kw', 'ELSE')) els = block();
        eat('kw', 'ENDIF');
        return { s: 'if', cond, then, els };
      }
      if (eat('kw', 'REPEAT')) { const body = block(); eat('kw', 'UNTIL'); return { s: 'repeat', body, cond: expr() }; }
      if (eat('kw', 'WHILE')) { const cond = expr(); const body = block(); eat('kw', 'ENDWHILE'); return { s: 'while', cond, body }; }
      if (is('kw', 'RETURN')) { const r = t[p++]; if (peek().line === r.line && !(peek().k === 'kw' && STOP.has(peek().v)) && !is('eof')) return { s: 'return', e: expr() }; return { s: 'return', e: null }; }
      if (is('path') || is('id')) {
        // assignment target: 'path' or 'path'[i]
        const save = p; const target = postfix();
        if (eat('op', '=')) return { s: 'set', target, e: expr() };
        p = save; return { s: 'expr', e: expr() };
      }
      if (is('kw', 'ELSE') || is('kw', 'ENDIF') || is('kw', 'UNTIL')) return null;
      return { s: 'expr', e: expr() };
    }
    function expr(): any { return orE(); }
    function orE(): any { let a = andE(); while (eat('kw', 'OR')) a = { e: 'or', a, b: andE() }; return a; }
    function andE(): any { let a = notE(); while (eat('kw', 'AND')) a = { e: 'and', a, b: notE() }; return a; }
    function notE(): any { if (eat('kw', 'NOT')) return { e: 'not', a: notE() }; return cmp(); }
    function cmp(): any {
      let a = add();
      for (;;) {
        const o = peek();
        if (o.k === 'op' && ['=', '<>', '<', '>', '<=', '>='].includes(o.v)) { p++; a = { e: 'cmp', o: o.v, a, b: add() }; continue; }
        if (o.k === 'kw' && (o.v === 'INLIST' || o.v === 'INCLUDES' || o.v === 'EXCLUDES')) { p++; a = { e: o.v.toLowerCase(), a, b: add() }; continue; }
        return a;
      }
    }
    function add(): any { let a = mul(); for (;;) { if (is('op', '+') || is('op', '-')) { const o = t[p++].v; a = { e: 'bin', o, a, b: mul() }; } else return a; } }
    function mul(): any { let a = unary(); for (;;) { if (is('op', '*') || is('op', '/')) { const o = t[p++].v; a = { e: 'bin', o, a, b: unary() }; } else return a; } }
    function unary(): any {
      if (eat('op', '-')) return { e: 'neg', a: unary() };
      if (eat('op', '+')) return unary();
      if (eat('kw', 'ISNULL')) return { e: 'isnull', a: unary() };
      return postfix();
    }
    function args(): any[] { const out: any[] = []; if (eat('op', ')')) return out; for (;;) { out.push(expr()); if (eat('op', ',')) continue; eat('op', ')'); return out; } }
    function postfix(): any {
      let a = primary();
      for (;;) {
        if (is('op', '(') && (a.e === 'var' || a.e === 'id')) { p++; a = { e: 'call', name: a.name, user: a.e === 'var', args: args() }; continue; }
        if (is('op', '[')) { p++; const i = expr(); eat('op', ']'); a = { e: 'idx', a, i }; continue; }
        return a;
      }
    }
    function primary(): any {
      const x = t[p++];
      if (!x) return { e: 'lit', v: null };
      if (x.k === 'num' || x.k === 'str') return { e: 'lit', v: x.v };
      if (x.k === 'path') return { e: 'var', name: x.v };
      if (x.k === 'id') return { e: 'id', name: x.v };
      if (x.k === 'op' && x.v === '(') { const e = expr(); eat('op', ')'); return e; }
      if (x.k === 'op' && x.v === '{') { const items: any[] = []; if (!eat('op', '}')) for (;;) { items.push(expr()); if (eat('op', ',')) continue; eat('op', '}'); break; } return { e: 'list', items }; }
      p--; p++; return { e: 'lit', v: null };
    }
    return block();
  }

  const cache = new Map<string, any[]>();
  const ast = (src: string) => { let a = cache.get(src); if (!a) { a = parse(src || ''); cache.set(src, a); } return a; };

  // ---------- evaluation
  const isNum = (v: any) => typeof v === 'number' || (typeof v === 'string' && v.trim() !== '' && !isNaN(Number(v)));
  const toNum = (v: any) => (v == null || v === '' ? 0 : typeof v === 'number' ? v : isNaN(Number(v)) ? 0 : Number(v));
  const toStr = (v: any) => (v == null ? '' : typeof v === 'number' ? String(+v.toFixed(10)) : String(v));
  const eq = (a: any, b: any) => {
    if (typeof a === 'number' || typeof b === 'number') { if ((a == null || isNum(a)) && (b == null || isNum(b))) return toNum(a) === toNum(b); }
    return toStr(a).trimEnd() === toStr(b).trimEnd();
  };
  const order = (a: any, b: any) => {
    if ((typeof a === 'number' || typeof b === 'number' || (isNum(a) && isNum(b))) && (a == null || isNum(a)) && (b == null || isNum(b))) return toNum(a) - toNum(b);
    const x = toStr(a), y = toStr(b); return x < y ? -1 : x > y ? 1 : 0;
  };
  const dayNum = (v: any): number | null => {
    if (v == null || v === '') return null;
    if (typeof v === 'number' && v < 100000) return v; // already a day number
    const s = String(v).replace(/[^0-9]/g, '');
    if (s.length < 8) return null;
    const d = Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8));
    return isNaN(d) ? null : Math.round(d / 864e5);
  };
  const roundTo = (x: number, step: number, f: (n: number) => number) => { if (!step) return f(x); const r = f(x / step + (f === Math.floor ? 1e-9 : f === Math.ceil ? -1e-9 : 0)) * step; return +r.toFixed(10); };

  class Ret { constructor(public v: any) {} }

  function run(model: any, input: Record<string, any>, opts: { calls?: (number | string | null)[]; date?: string; callPath?: string; maxSteps?: number; stopWhen?: { path: string; in: any[] } | null } = {}) {
    const S: Record<string, any> = { ...input };
    const unknown: Record<string, number> = {}; const miss = (k: string) => { unknown[k] = (unknown[k] || 0) + 1; };
    const today = dayNum(opts.date || new Date().toISOString().slice(0, 10)) as number;
    let budget = opts.maxSteps || 2_000_000;
    const tick = () => { if (--budget < 0) throw new Error('step budget exceeded'); };
    const frames: Record<string, any>[] = [];
    const read = (name: string) => {
      const f = frames[frames.length - 1];
      if (f && Object.prototype.hasOwnProperty.call(f, name)) return f[name];
      return S[name];
    };
    const write = (name: string, v: any) => { const f = frames[frames.length - 1]; if (f && Object.prototype.hasOwnProperty.call(f, name)) f[name] = v; else S[name] = v; };
    const ref = (n: any): { get: () => any; set: (v: any) => void } => {
      if (n.e === 'var' || n.e === 'id') return { get: () => read(n.name), set: v => write(n.name, v) };
      if (n.e === 'idx') {
        const base = ref(n.a); const i = Math.max(1, Math.round(toNum(ev(n.i))));
        return { get: () => { const a = base.get(); return Array.isArray(a) ? a[i - 1] : i === 1 ? a : null; },
          set: v => { let a = base.get(); if (!Array.isArray(a)) a = a == null ? [] : [a]; a = a.slice(); while (a.length < i) a.push(null); a[i - 1] = v; base.set(a); } };
      }
      return { get: () => ev(n), set: () => miss('assign to expression') };
    };
    const listOf = (v: any): any[] => (Array.isArray(v) ? v : v == null ? [] : [v]);
    const BUILTIN: Record<string, (...a: any[]) => any> = {
      SUBPOP: (name: any) => (subpop(String(name)) ? 'True' : 'False'),
      SUBSTRING: (s: any, start: any, len: any) => { const x = toStr(s); const b = Math.max(1, toNum(start)); return len == null ? x.slice(b - 1) : x.substr(b - 1, Math.max(0, toNum(len))); },
      STRING: (...a: any[]) => a.map(toStr).join(''),
      TOSTRING: (a: any) => toStr(a),
      TONUMERIC: (a: any) => toNum(typeof a === 'string' ? a.trim() : a),
      TRIM: (a: any) => toStr(a).trim(),
      FIND: (s: any, sub: any) => toStr(s).indexOf(toStr(sub)) + 1,
      MIN: (...a: any[]) => Math.min(...a.map(toNum)),
      MAX: (...a: any[]) => Math.max(...a.map(toNum)),
      REM: (a: any, b: any) => toNum(a) % toNum(b),
      ROUNDD: (x: any, s: any) => roundTo(toNum(x), toNum(s ?? 1), Math.floor),
      ROUNDU: (x: any, s: any) => roundTo(toNum(x), toNum(s ?? 1), Math.ceil),
      ROUNDN: (x: any, s: any) => roundTo(toNum(x), toNum(s ?? 1), Math.round),
      TODATE: (s: any) => dayNum(s),
      SYSTEMDATE: () => today,
      DAYS: (a: any, b: any) => (a == null || b == null ? null : toNum(b) - toNum(a)),
      LENGTH: (s: any) => toStr(s).length,
      ABS: (x: any) => Math.abs(toNum(x)),
    };
    function ev(n: any): any {
      tick();
      switch (n.e) {
        case 'lit': return n.v;
        case 'var': case 'id': return read(n.name);
        case 'idx': return ref(n).get();
        case 'list': return n.items.map(ev);
        case 'neg': return -toNum(ev(n.a));
        case 'not': return !truthy(ev(n.a));
        case 'and': return truthy(ev(n.a)) && truthy(ev(n.b));
        case 'or': return truthy(ev(n.a)) || truthy(ev(n.b));
        case 'isnull': { const v = ev(n.a); return v == null; }
        case 'bin': { const a = ev(n.a), b = ev(n.b); if (n.o === '+') return toNum(a) + toNum(b); if (n.o === '-') return toNum(a) - toNum(b); if (n.o === '*') return toNum(a) * toNum(b); const d = toNum(b); return d === 0 ? 0 : toNum(a) / d; }
        case 'cmp': { const a = ev(n.a), b = ev(n.b); switch (n.o) { case '=': return eq(a, b); case '<>': return !eq(a, b); case '<': return order(a, b) < 0; case '>': return order(a, b) > 0; case '<=': return order(a, b) <= 0; default: return order(a, b) >= 0; } }
        case 'inlist': { const a = ev(n.a); return listOf(ev(n.b)).some(x => eq(a, x)); }
        case 'includes': { const a = ev(n.a), b = ev(n.b); if (Array.isArray(a)) return a.some(x => eq(x, b)); return toStr(a).includes(toStr(b)); }
        case 'excludes': { const a = ev(n.a), b = ev(n.b); if (Array.isArray(a)) return !a.some(x => eq(x, b)); return !toStr(a).includes(toStr(b)); }
        case 'call': {
          const up = String(n.name).toUpperCase();
          if (!n.user && BUILTIN[up]) return BUILTIN[up](...n.args.map(ev));
          const f = model.functions?.[n.name];
          if (f) return callFn(n.name, f, n.args.map(ev));
          miss(`function ${n.name}`); return null;
        }
      }
      miss(`expression ${n.e}`); return null;
    }
    const truthy = (v: any) => v === true || (typeof v === 'number' && v !== 0) || (typeof v === 'string' && /^(true|y)$/i.test(v));
    function exec(stmts: any[]) {
      for (const s of stmts) {
        tick();
        switch (s.s) {
          case 'set': ref(s.target).set(ev(s.e)); break;
          case 'expr': ev(s.e); break;
          case 'if': exec(truthy(ev(s.cond)) ? s.then : s.els); break;
          case 'repeat': { let k = 0; do { exec(s.body); if (++k > 10000) { miss('loop limit'); break; } } while (!truthy(ev(s.cond))); break; }
          case 'while': { let k = 0; while (truthy(ev(s.cond))) { exec(s.body); if (++k > 10000) { miss('loop limit'); break; } } break; }
          case 'return': throw new Ret(s.e ? ev(s.e) : null);
        }
      }
    }
    function script(src: string) { try { exec(ast(src)); } catch (e) { if (!(e instanceof Ret)) throw e; } }
    function callFn(name: string, f: any, args: any[]) {
      const frame: Record<string, any> = {}; (f.params || []).forEach((p: string, i: number) => { frame[p] = args[i] ?? null; });
      frames.push(frame);
      try { exec(ast(f.script)); return null; } catch (e) { if (e instanceof Ret) return e.v; throw e; } finally { frames.pop(); }
    }
    function cond(src: string): boolean {
      // always read as one expression: as a statement, "'x' = "A" AND 'y' > 5" would be a value given to 'x'
      try { return truthy(ev(parseExprOnly(src))); } catch { return false; }
    }
    const exprCache = new Map<string, any>();
    function parseExprOnly(src: string) {
      let x = exprCache.get(src); if (x) return x;
      const stmts = parse(`IF ${src}\nTHEN ENDIF`); x = stmts[0]?.cond ?? { e: 'lit', v: false }; exprCache.set(src, x); return x;
    }
    const subpopMemo = new Map<string, boolean>();
    function subpop(name: string): boolean {
      const src = model.subpops?.[name];
      if (src == null) { miss(`subpop ${name}`); return false; }
      if (!String(src).trim()) return false;
      return truthy(ev(parseExprOnly(src)));
    }
    void subpopMemo;
    function classify(cs: any, v: any): string {
      for (const iv of cs.intervals || []) {
        if (iv.others) continue;
        for (const r of iv.ranges || []) if (inRange(r, v, cs.type)) return iv.outcome || iv.name;
      }
      const o = (cs.intervals || []).find((x: any) => x.others); return o ? o.outcome || o.name : 'Others';
    }
    function inRange(r: string, v: any, type: number): boolean {
      const s = String(r).trim(); if (!s) return false;
      if (s.startsWith('"')) return s.split(',').map(x => x.trim().replace(/^"|"$/g, '')).some(x => eq(v, x));
      const m = s.match(/^(lo|low|-?[\d.]+)\s*-\s*(hi|high|-?[\d.]+)$/i);
      if (m && v != null && v !== '') { const x = toNum(v); const lo = /^lo/i.test(m[1]) ? -Infinity : Number(m[1]); const hi = /^hi/i.test(m[2]) ? Infinity : Number(m[2]); return x >= lo && x <= hi; }
      if (isNum(s)) return v != null && v !== '' && (type === 1 ? toNum(v) === Number(s) : eq(v, s));
      return eq(v, s);
    }
    const findClassSet = (obj: string) => (model.classsets || []).find((c: any) => obj === `${c.char}.${c.name}` || obj.endsWith(`.${c.name}`)) || null;

    // decision tables written by policy rule sets / decision setting, merged by merge
    type Dt = { category: string | null; codes: string[]; text: string | null };
    const dtOf = (p: string): Dt => { const v = S[p]; return v && typeof v === 'object' && !Array.isArray(v) && 'codes' in v ? v : { category: null, codes: [], text: null }; };
    const mapOut = (fp: any, key: string) => { const m = fp.map || {}; return m[key] ?? m['*' + key] ?? null; };
    function putDecision(fp: any, dt: Dt) {
      const set = (k: string, v: any) => { const p = mapOut(fp, k); if (p) S[p] = v; };
      set('Sorted_Decision_Table', dt); set('Decision Table', dt); set('Decision_Table', dt);
      set('Sorted_Reason_codes', dt.codes.slice()); set('Reason Code', dt.codes.slice()); set('Reason Code Table', dt.codes.slice());
      set('Decision_Category', dt.category); set('Decision Category', dt.category);
      set('Decision_Text', dt.text); set('Decision Text', dt.text);
    }
    function ruleSet(name: string): Dt {
      const rs = model.ruleSets?.[name]; if (!rs) { miss(`policy rule set ${name}`); return { category: null, codes: [], text: null }; }
      const fired = new Map<string, { code: string; prio: number }[]>();
      const done = new Set<string>();
      for (const m of rs.map || []) {
        if (done.has(m.rule)) continue; done.add(m.rule);
        const pr = model.policyRules?.[m.rule]; if (!pr) { miss(`policy rule ${m.rule}`); continue; }
        let hit = false; try { hit = cond(pr.script); } catch { hit = false; }
        if (pr.mode === false) hit = !hit;
        if (hit) { const l = fired.get(m.category) || []; l.push({ code: pr.code || m.rule, prio: m.priority }); fired.set(m.category, l); }
      }
      const seq = rs.sequence || { first: null, next: {} }; let cat: string | null = seq.first; const seen = new Set<string>(); let chosen: string | null = null; let last: string | null = null;
      while (cat && !seen.has(cat)) { seen.add(cat); last = cat; if ((fired.get(cat) || []).length) { chosen = cat; break; } cat = seq.next?.[cat]?.f || null; }
      chosen = chosen || last;
      const catOrder = Array.from(seen.size ? seen : new Set(Object.keys(seq.next || {})));
      const codes = Array.from(fired.entries()).sort((a, b) => catOrder.indexOf(a[0]) - catOrder.indexOf(b[0])).flatMap(([, l]) => l.sort((x, y) => x.prio - y.prio).map(x => x.code));
      return { category: chosen, codes, text: chosen };
    }
    function scorecard(name: string) {
      const sc = model.scorecards?.[name]; if (!sc) { miss(`scorecard ${name}`); return 0; }
      let total = 0;
      for (const el of sc.elements || []) {
        if (el.kind === 'ClassSet') {
          const cs = findClassSet(el.name); if (!cs) { miss(`class set ${el.name}`); continue; }
          const o = classify(cs, read(cs.char)); const r = (el.rules || []).find((x: any) => x.outcome === o);
          total += r ? toNum(r.weight) : toNum(el.default);
        } else {
          const f = model.functions?.[el.name];
          if (f) total += toNum(callFn(el.name, f, [])); else if (el.name in S) total += toNum(S[el.name]); else miss(`score element ${el.name}`);
        }
      }
      return total;
    }
    function table(name: string, entry: string | null, fp: any) {
      const tb = model.tables?.[name]; if (!tb) { miss(`table ${name}`); return; }
      if (!entry) return; // a table step with no row picked does nothing
      const row = tb.rows?.[entry]; if (!row) { miss(`table row ${name} / ${entry}`); return; }
      const frame: Record<string, any> = {};
      for (const [c, v] of Object.entries(row)) frame[`$.${c}.value`] = isNum(v) && !/^0\d/.test(String(v)) ? Number(v) : v;
      for (const c of tb.controls || []) if (!(`$.${c}.value` in frame)) frame[`$.${c}.value`] = null;
      const p = mapOut(fp, 'Table entry name'); if (p) S[p] = entry;
      const g = mapOut(fp, 'Strategy grid name'); if (g) S[g] = name;
      frames.push(frame);
      try { exec(ast(tb.exec || '')); } catch (e) { if (!(e instanceof Ret)) throw e; } finally { frames.pop(); }
    }
    let treeResult: string | null = null;
    function flow(name: string) {
      const f = model.flows?.[name]; if (!f) { miss(`flow ${name}`); return; }
      for (const po of f.body || []) node(po);
    }
    function subroutine(name: string) { const s = model.subroutines?.[name]; if (!s) { miss(`subroutine ${name}`); return; } for (const fl of s) flow(fl); }
    function fpRun(fp: any) {
      if (!fp) return;
      switch (fp.type) {
        case 'strategytable': return table(fp.obj, fp.entry || null, fp);
        case 'valuesetting': for (const [k, v] of fp.vals || []) S[k] = isNum(v) && !/^0\d/.test(String(v)) ? Number(v) : v; return;
        case 'deriveddata': if (fp.obj && !/^do nothing$/i.test(fp.obj)) { const d = model.derived?.[fp.obj]; if (d == null) miss(`derived ${fp.obj}`); else script(d); } return;
        case 'policyruleset': if (fp.obj && !/^do nothing$/i.test(fp.obj)) putDecision(fp, ruleSet(fp.obj)); return;
        case 'decisionsetting': if (fp.cat || fp.code) putDecision(fp, { category: fp.cat || null, codes: fp.code ? [fp.code] : [], text: fp.cat || null }); return;
        case 'merge': {
          const a = dtOf(fp.t1), b = dtOf(fp.t2);
          const m: Dt = a.codes.length || a.category ? { category: a.category ?? b.category, codes: [...a.codes, ...b.codes.filter(c => !a.codes.includes(c))], text: a.text ?? b.text } : b;
          putDecision(fp, m); return;
        }
        case 'scorecard': if (fp.obj) { const p = mapOut(fp, 'Score'); const v = scorecard(fp.obj); if (p) S[p] = v; } return;
        case 'actionsetter': if (fp.obj) { const a = model.actionSetters?.[fp.obj]; if (a) for (const po of a.body || []) node(po); else miss(`action setter ${fp.obj}`); } return;
        case 'performflow': case 'complex': case 'perform': if (fp.obj) flow(fp.obj); return;
        case 'treesplitoutcome': if (fp.obj) treeResult = fp.obj; return;
        case 'goto': case 'subpop': case 'classsetmapping': case 'treesplit': return;
      }
      miss(`step ${fp.type}`);
    }
    function node(po: any) {
      tick();
      if (po.sub) subroutine(po.sub);
      const split = po.t === 'subpopsplit' || po.t === 'classsetsplit' || po.t === 'treesplit';
      if (!split) fpRun(po.fp);
      for (const k of po.kids || []) node(k);
      if (!split) return;
      let outcome: string;
      if (po.t === 'subpopsplit') outcome = subpop(po.fp?.obj || '') ? 'True' : 'False';
      else if (po.t === 'classsetsplit') {
        const cs = findClassSet(po.fp?.obj || ''); const charPath = cs?.char || String(po.fp?.obj || '').split('.').slice(0, -1).join('.');
        outcome = cs ? classify(cs, read(charPath)) : (miss(`class set ${po.fp?.obj}`), 'Others');
      } else {
        const tr = model.trees?.[po.fp?.obj || '']; treeResult = null;
        if (tr) for (const x of tr.body || []) node(x); else miss(`tree ${po.fp?.obj}`);
        outcome = treeResult || 'Others';
      }
      const br = (po.br || []).find((b: any) => b.o === outcome) || (po.br || []).find((b: any) => /^others$|^default$/i.test(b.o));
      if (br) for (const k of br.po || []) node(k);
    }

    const callPath = opts.callPath || model.callPath || null;
    const calls = opts.calls && opts.calls.length ? opts.calls : [null];
    const entry = model.entry;
    for (const c of calls) {
      if (c != null && callPath) S[callPath] = c;
      if (entry) flow(entry);
      // the calling system stops calling once a call answers with a final outcome
      if (opts.stopWhen && opts.stopWhen.path && (opts.stopWhen.in || []).some((v: any) => eq(S[opts.stopWhen!.path], v))) break;
    }
    return { state: S, unknown };
  }
  // field map: the caller's words → legacy data paths (inputs), legacy paths → the caller's words (outputs)
  const getPath = (o: any, p: string) => (o && Object.prototype.hasOwnProperty.call(o, p) ? o[p] : String(p).split('.').reduce((x: any, k: string) => (x == null ? undefined : x[k]), o));
  function mapIn(fm: any, input: any) {
    const S: Record<string, any> = {};
    for (const m of fm?.inputs || []) {
      let v = getPath(input, m.from); if (v === undefined) continue;
      if (m.code && typeof v === 'string' && v.includes(':')) v = v.slice(0, v.indexOf(':')).trim();
      if (m.values && Object.prototype.hasOwnProperty.call(m.values, String(v))) v = m.values[String(v)];
      S[m.to] = v;
    }
    return S;
  }
  function mapOut(fm: any, state: any) {
    const out: Record<string, any> = {};
    for (const m of fm?.outputs || []) {
      let v = state[m.from];
      // reasons stay a list, so the codes are raised as reasons of the product; reasons kept under several paths add up
      if (m.to === 'reasons') {
        const l: any[] = Array.isArray(v) ? v : Array.isArray(v?.codes) ? v.codes : v == null ? [] : String(v).split(m.join || ':');
        out.reasons = out.reasons || [];
        for (const x of l) { const c = String(x ?? '').trim(); const code = c && m.values && Object.prototype.hasOwnProperty.call(m.values, c) ? String(m.values[c] ?? '') : c; if (code && !out.reasons.includes(code)) out.reasons.push(code); }
        continue;
      }
      if (Array.isArray(v)) v = v.filter((x: any) => x != null && x !== '').join(m.join ?? ':');
      const key = v == null ? '' : String(v);
      if (m.values && Object.prototype.hasOwnProperty.call(m.values, key)) v = m.values[key];
      out[m.to] = v === undefined ? null : v === '' ? null : v;
    }
    return out;
  }
  // without a map of the outputs: the values this call set, by their own names
  function setValues(state: any, start: any, callPath?: string | null) {
    const out: Record<string, any> = {};
    for (const k of Object.keys(state)) {
      const v = state[k]; if (k === callPath || v === undefined || (v !== null && typeof v === 'object' && !Array.isArray(v))) continue;
      if (!Object.prototype.hasOwnProperty.call(start, k) || JSON.stringify(v) !== JSON.stringify(start[k])) out[k] = v;
    }
    return out;
  }
  return { run, parse, mapIn, mapOut, setValues, functions: FUNCTIONS, steps: STEPS };
}
