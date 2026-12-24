// What of an imported strategy the runtime does not run, found before anything runs: every script is read and the names in it are
// looked up, every process step is checked by its type and by the object it names. So "mapped" in the mapping report means that it runs.
import { createStrategyRuntime } from './strategy-runtime.js';

const RT = createStrategyRuntime();
const has = (o: any, k: string) => !!o && Object.prototype.hasOwnProperty.call(o, k);
const NOTHING = /^do nothing$/i;
/** Told for each object that is named: its kind as the report calls it, and its name. False when the file does not hold it. */
type Look = (kind: string, name: string) => boolean;

/** What is not understood in a script, in words. condition: it is one comparison. columns: the names a strategy table gives its script. params: those a function gets. */
export function scriptGaps(src: string, model: any, look: Look, o: { condition?: boolean; columns?: string[]; params?: string[] } = {}): string[] {
  const out = new Set<string>(), text = String(src || '');
  // the text without quotes and remarks, read in the order of the runtime
  const bare = text.replace(/"[^"]*"?|'[^'\n]*'?|\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\n]*/g, ' ').replace(/!=/g, ' ');
  const odd = Array.from(new Set(bare.match(/[^\sA-Za-z0-9_$.=<>+\-*/(),{}[\];]/g) || []));
  if (odd.length) out.add(`the sign ${odd.join(' ')} is not read`);
  const count = (w: string) => (bare.match(new RegExp(`\\b${w}\\b`, 'gi')) || []).length;
  for (const [a, b] of [['IF', 'ENDIF'], ['REPEAT', 'UNTIL'], ['WHILE', 'ENDWHILE']]) if (count(a) !== count(b)) out.add(`${a} and ${b} do not pair up`);
  let body: any[];
  try { body = RT.parse(o.condition ? `IF ${text}\nTHEN ENDIF` : text); } catch (e: any) { return [`cannot be read: ${String(e?.message || e)}`]; }
  const given = new Set<string>(['NULL', ...(o.params || [])]);
  const targets = (l: any[]) => { for (const s of l || []) { if (s.s === 'set' && s.target?.e === 'id') given.add(s.target.name); targets(s.then); targets(s.els); targets(s.body); } };
  const name = (n: any) => {
    const col = String(n.name).match(/^\$\.(.+)\.value$/);
    if (col && o.columns) { if (!o.columns.includes(col[1])) out.add(`the table has no column ${col[1]}`); return; }
    if (n.e === 'id' && !given.has(n.name) && !has(model.chars, n.name)) out.add(`${n.name} is not known`);
  };
  const expr = (n: any): void => {
    if (!n) return;
    if (n.e === 'lit') { if (n.v === null) out.add('a part of it cannot be read'); return; }
    if (n.e === 'var' || n.e === 'id') return name(n);
    if (n.e === 'call') {
      const up = String(n.name).toUpperCase(), built = !n.user && RT.functions.includes(up);
      if (!built && !look('user function', n.name)) out.add(`function ${n.name} is not known`);
      if (built && up === 'SUBPOP' && n.args[0]?.e === 'lit' && !look('sub-population', String(n.args[0].v))) out.add(`sub-population ${n.args[0].v} is not in the file`);
      n.args.forEach(expr); return;
    }
    if (n.e === 'list') { n.items.forEach(expr); return; }
    expr(n.a); expr(n.b); expr(n.i);
  };
  const run = (l: any[]) => {
    for (const s of l || []) {
      if (s.s === 'set') { expr(s.target); expr(s.e); }
      // a line that is no statement: a word of the language the runtime does not have, or a value nobody takes
      else if (s.s === 'expr') { if (s.e?.e === 'id') out.add(`${s.e.name} is not known`); else { if (s.e?.e !== 'call') out.add('a line of it does nothing'); expr(s.e); } }
      else { expr(s.cond); expr(s.e); run(s.then); run(s.els); run(s.body); }
    }
  };
  if (!o.condition) { targets(body); run(body); return Array.from(out); }
  if (!text.trim()) return [];
  if (body.length !== 1 || body[0].s !== 'if' || body[0].then.length || body[0].els.length) out.add('only its first comparison is read');
  expr(body[0]?.cond); return Array.from(out);
}

/** Every component of a model with what of it does not run, and the objects that are named but not in the file. */
export function checkModel(model: any) {
  const PLACE: Record<string, any> = { 'user function': model.functions, 'derived data': model.derived, 'sub-population': model.subpops, 'strategy table': model.tables, 'policy rule': model.policyRules,
    'policy rule set': model.ruleSets, scorecard: model.scorecards, 'process flow': model.flows, 'subroutine flow': model.subroutines, tree: model.trees, 'action setter': model.actionSetters };
  const gaps = new Map<string, string[]>(), missing = new Map<string, { kind: string; name: string; by: string[] }>();
  const setOf = (obj: string) => (model.classsets || []).find((c: any) => obj === `${c.char}.${c.name}` || obj.endsWith(`.${c.name}`));
  let by = '';
  const look: Look = (kind, name) => {
    if (kind === 'class set' ? !!setOf(name) : has(PLACE[kind], name)) return true;
    const k = `${kind}|${name}`, m = missing.get(k) || { kind, name, by: [] }; if (!m.by.includes(by)) m.by.push(by); missing.set(k, m); return false;
  };
  const steps = (body: any[]): string[] => {
    const out = new Set<string>(); const need = (kind: string, name: any) => { if (name && !look(kind, String(name))) out.add(`${kind} ${name} is not in the file`); };
    const node = (po: any) => {
      const fp = po.fp, obj = fp?.obj, at = po.n ? `step "${po.n}"` : 'a step'; if (po.sub) need('subroutine flow', po.sub);
      if (po.t === 'subpopsplit') need('sub-population', obj); else if (po.t === 'classsetsplit') need('class set', obj); else if (po.t === 'treesplit') need('tree', obj);
      else {
        if (po.br?.length) out.add(`the branches of ${at} are not run`);
        if (fp && !RT.steps.includes(fp.type)) out.add(`${at} is not run${fp.type ? `: its type is ${fp.type}` : ''}`);
        else if (fp?.type === 'strategytable') { need('strategy table', obj); if (fp.entry && has(model.tables, obj) && !has(model.tables[obj].rows, fp.entry)) out.add(`strategy table ${obj} has no row ${fp.entry}`); }
        else if (fp?.type === 'deriveddata' && !NOTHING.test(obj || '')) need('derived data', obj);
        else if (fp?.type === 'policyruleset' && !NOTHING.test(obj || '')) need('policy rule set', obj);
        else if (fp?.type === 'scorecard') need('scorecard', obj);
        else if (fp?.type === 'actionsetter') need('action setter', obj);
        else if (fp && ['performflow', 'complex', 'perform'].includes(fp.type)) need('process flow', obj);
      }
      (po.kids || []).forEach(node); (po.br || []).forEach((b: any) => (b.po || []).forEach(node));
    };
    (body || []).forEach(node); return Array.from(out);
  };
  const each = (kind: string, fn: (x: any) => string[]) => { for (const [n, x] of Object.entries<any>(PLACE[kind] || {})) { by = n; const g = fn(x); if (g.length) gaps.set(`${kind}|${n}`, g); } };
  const script = (s: string, o?: { condition?: boolean; columns?: string[]; params?: string[] }) => scriptGaps(s, model, look, o);
  const condition = (s: string) => (String(s || '').trim() ? script(s, { condition: true }) : ['empty condition: always false']);
  each('user function', f => [...(f.count > f.params.length ? [`${f.count - f.params.length} parameter(s) are not named in its script`] : []), ...script(f.script, { params: f.params })]);
  each('derived data', s => script(s)); each('sub-population', condition); each('policy rule', p => (p.script.trim() ? condition(p.script) : ['empty condition']));
  each('strategy table', t => (t.exec.trim() ? script(t.exec, { columns: t.controls }) : ['no script: its values are not used']));
  each('policy rule set', r => Array.from(new Set<string>(r.map.map((m: any) => m.rule))).filter(n => !look('policy rule', n)).map(n => `policy rule ${n} is not in the file`));
  each('scorecard', s => s.elements.filter((e: any) => (e.kind === 'ClassSet' ? !look('class set', e.name) : !has(model.functions, e.name) && !has(model.chars, e.name))).map((e: any) => `${e.name} is not in the file`));
  each('process flow', f => steps(f.body)); each('tree', f => steps(f.body)); each('action setter', f => steps(f.body));
  each('subroutine flow', l => l.filter((n: string) => !look('process flow', n)).map((n: string) => `process flow ${n} is not in the file`));
  for (const c of model.classsets || []) {
    // a band that is no list, no range and no number is compared as a text, which no number ever equals
    const odd = c.type !== 1 ? [] : c.intervals.filter((i: any) => !i.others).flatMap((i: any) => i.ranges).filter((r: string) => !/^".*"$|^(lo|low|-?[\d.]+)\s*-\s*(hi|high|-?[\d.]+)$|^-?[\d.]+$/i.test(String(r).trim()));
    if (odd.length) gaps.set(`class set|${c.name}`, [`the range ${odd.slice(0, 3).join(', ')} is not read`]);
  }
  return { gapsOf: (kind: string, name: string) => gaps.get(`${kind}|${name}`) || [], missing: Array.from(missing.values()) };
}
