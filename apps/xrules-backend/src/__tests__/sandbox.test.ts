// npx tsx --test src/__tests__/sandbox.test.ts
// Code written by users stays in: expressions are read against a closed list, scripts run in a process that has nothing.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { Script, createContext } from 'node:vm';
import { AsyncLocalStorage } from 'node:async_hooks';
import { evalExpression, readExpression, runScripting, setSolveResolver } from '../services/sandbox.service.js';
import { assertScriptLanguage } from '../services/script-language.js';
import { CHILD_SOURCE } from '../services/sandbox-child.js';
import { compileExpr, getter } from '../services/expr.js';
import { runCalc, tryLocalExecutor } from '../services/execute.service.js';
import { runFlow } from '../services/flow-runtime.service.js';
import { evaluateTable } from '../services/table-eval.js';
import { stepSource } from '../platform/migrate/strategy-xml.js';
import { AppError } from '../utils/errors.js';

process.env.SANDBOX_TEST_SECRET = 'top-secret';
after(() => { delete process.env.SANDBOX_TEST_SECRET; });
const js = (source: string, input: any = {}, vars?: any, more: any = {}) => runScripting({ source, ...more }, input, vars, { projectId: 'p1' });

// ---------- expressions
const data = () => ({
  input: { qty: 3, price: 2.5, amount: 12000, s: 'Hello World', name: 'สมชาย', d: '2025-01-31', none: null, 'a b': 7, list: [3, 1, 2], when: new Date(1700000000000), body: { score: 650, items: [{ a: 1, k: 'x' }, { a: 5, k: 'y' }, { a: 3, k: 'x' }] } },
  x: 4, ชื่อ: 'ก', weightKg: 2, distanceKm: 100, express: true, subtotal: 200, tax: 14, outcome: 'Approve', approved: true, impact: 3, strategic_fit: 4, readiness: 'ready', unit_price: '12.5', year: 2025,
  tier: { discountPercent: 10 }, disc: { discountPercent: 12 }, checks: { r2: { decision: 'block' } }, IF: (c: any, a: any, b: any) => (c ? a : b), Math, Date, JSON,
});
/** What the same text gave before: JavaScript, with the names of the scope. */
const asJs = (e: string) => new Script(`(function (s) { with (s) { return (${e}); } })`).runInContext(createContext({}))(data());

test('expressions in use (templates, seeds, demos, docs, screens) give the same answers', () => {
  for (const e of ['input.qty * input.price', "'stop'", "'go'", "outcome === 'Approve'", 'input.body.score >= 700', 'input.body.score >= 600', 'impact * 10 + strategic_fit * 5', 'Math.round(subtotal * (input.taxRate || 0.07) * 100) / 100',
    'Math.round((subtotal + tax) * 100) / 100', 'Math.round((input.amount - input.amount * tier.discountPercent / 100) * 100) / 100', '50 + (weightKg * 12) + (distanceKm * 0.5) + (express ? 100 : 0)', 'input.price > 0', 'readiness == "ready" && strategic_fit >= 3',
    'disc.discountPercent >= 10', "checks.r2.decision === 'block' || checks.r2 && checks.r2.decision === 'block'", 'approved', 'input.amount ?? 0', '{"score": input.amount * 0.1}', 'input.amount > 10000', '["A","Approve"].includes(outcome)', 'Number(unit_price)', 'unit_price', 'year >= 2025']) assert.equal(JSON.stringify(evalExpression(e, data())), JSON.stringify(asJs(e)), e);
});
test('operators, texts, lists, dates and arrow functions work as in JavaScript', () => {
  const same = String.raw`-2 + +'3'¦!0¦~5¦2 ** 3 ** 2¦(-2) ** 2¦7 % 4 - 3 / 2¦1 - 2 - 3¦1 < 2 === true¦5 & 3 | 8 ^ 1¦-9 >>> 28¦-9 >> 1 << 2¦1 ? 2 ? 'a' : 'b' : 'c'¦null ?? 'd'¦x, 9¦0x1F + 0b11 + 0o17 + 010 + 1_000 + .5 + 5. + 1e3 + 09¦'a' in checks¦'r2' in checks¦input['a b']
input.list[0] + input.list['1']¦input.list.slice().sort()¦[...input.list].sort((a, b) => b - a)¦[...'abc', ...input.list]¦Math.max(...input.list, 9)¦input.s.split(' ')¦input.s.replace(/o/g, '0')¦/^\d{4}-\d\d/.test(input.d)¦input.d.match(/(\d+)-(\d+)/)[2]¦input.s.replace(/(\w+) (\w+)/, (m, a, b) => b + a)¦input.d.match('\\d+')[0]
new Date(input.d).getTime()¦new Date(2024, 0, 31).toString()¦input.when.getFullYear()¦input.when > new Date(0)¦Date.UTC(2024, 1, 1)¦input.when - 0¦JSON.stringify(input.body)¦JSON.parse('{"a":[1]}').a[0]¦Number('12.5') + parseInt('7px') + parseFloat('1.5')¦String(null) + Boolean('')¦isNaN('q')¦Number.isInteger(4)¦(1234.567).toFixed(1)¦(1234567.891).toLocaleString('en-US')¦"it's \"q\" \n\t\u0041\x41\u{1F600}"
input.body.items.filter(i => i.a > 1).map(i => i.a * 2)¦input.body.items.reduce((s, i) => s + i.a, 0)¦Object.entries(checks.r2).map(([k, v]) => k + '=' + v).join('&')¦input.body.items.map(({ a, k: z }) => z + a)¦(q => w => q + w)(4)(5)¦Array.from({ length: 3 }, (_, i) => i * i)¦Object.assign({}, { a: 1 }, { b: 2 })¦{ a: 1, 'b c': [1, 2], [input.s]: x, x, ...input.body.items[0] }
input.none?.x.y¦input.body?.items?.[1]?.k¦input.nope?.()¦input.s?.toUpperCase()¦typeof nothing¦typeof input.s.length¦input.s[4]¦'5' * '2'¦'5' + 2¦[1,[2,[3]]].flat(Infinity)¦input.list.flatMap(q => [q, q])¦'ab'.padStart(5, '*') + 'x'.repeat(3)¦input.name.length + ชื่อ¦/* note */ 1 + 1¦input.list.at(-1)¦10/2/5¦input.list.length/3¦IF(x > 3, 'big', 'small')¦undefined`.split(/[¦\n]/);
  for (const e of [...same, '`Line ${input.qty}: ${input.s + `-${x}`} {}`', '`${input.list} ${null}`']) assert.deepStrictEqual(JSON.stringify([evalExpression(e, data())]), JSON.stringify([asJs(e)]), e);
});
const OUT = ['Math.constructor.constructor("return process")().env.SANDBOX_TEST_SECRET', 'Math["constr" + "uctor"]', 'Math[["constructor"]]', 'Math[{ toString: () => "constructor" }]', '(() => 1).constructor("return 1")()', '"".constructor', '[].constructor.constructor("return 1")()', 'IF.constructor("return 1")()', 'IF.call(null, 1, 2)',
  'input.__proto__', 'input["__proto__"]', '({ __proto__: input })', '({ "constructor": 1 })', 'Object.prototype', 'Object.getPrototypeOf(input)', 'Object.getOwnPropertyDescriptor(input, "s")', 'Object.defineProperty(Math, "max", { value: 1 })', 'Object["getPrototypeOf"](x)', 'JSON.parse.constructor("return 1")()',
  'process', 'process.env', 'globalThis', 'require("fs")', 'Function("return 1")()', 'eval("1")', 'Reflect', 'Symbol', 'Proxy', 'this', 'new Function("return 1")', 'new Proxy({}, {})', 'import("fs")', 'import.meta', 'function () { return 1 }', '(() => { return 1 })()', 'class {}', 'x = 5', 'input.x = 5', 'x++', 'x += 1', 'delete input.s', 'Math.max`1`', 'async () => 1', 'await 1',
  '1) + (2', '1; 2', '1 } 2', 'input.list.push(1)', '[1].map(Object)', 'Math', 'JSON', '[Math]', '({ Math })', 'Object', 'Date', '__scope', 'toString', 'valueOf()', 'hasOwnProperty("x")', '\\u0063onstructor', 'input.\\u0063onstructor'];
test('an expression reaches nothing but its scope and the listed functions', () => {
  for (const e of OUT) assert.throws(() => evalExpression(e, data()), (x: any) => !String(x.message).includes('top-secret'), e);
  for (const e of ['Object.assign(Math, { max: x }) && 1', 'Object.assign(Date, { now: x }) && 1']) { try { evalExpression(e, data()); } catch { /* refused */ } }
  assert.equal(Math.max(1, 2), 2); assert.equal(typeof Date.now(), 'number');
});
test('a built-in function that got into the data cannot be called or handed to another one', () => {
  const s = { F: Function, o: { F: Function }, l: [Function], text: ['return 7'], IF: (c: any, a: any, b: any) => (c ? a : b), take: () => Function };
  for (const e of ['F("return 7")()', 'o.F("return 7")()', 'l[0]("return 7")()', 'text.map(F)', 'text.map(o.F)', 'text.map(l.find(() => true))', 'text.map(...l)', 'l.map(f => f("return 7"))', 'l.map(f => text.map(f))', 'take()("return 7")()', 'text.map(take())', 'IF(1, F, 0)("return 7")()', 'text.map(l.at(0))', 'Array.from(text, F)', 'text[0].replace("return 7", F)', 'Object.values(o).map(g => g("return 7"))', 'text.reduce(l[0], "a")']) assert.throws(() => evalExpression(e, s), TypeError, e);
});
test('words of formulas read the data only', () => {
  const g = getter({ a: { b: 1 }, 'x y': 2, s: 'abc', l: [1, 2] });
  assert.deepEqual(['a.b', 'x y', 's.length', 'l.length', 'l.1', 'a.z.q'].map(g), [1, 2, 3, 2, 2, undefined]);
  assert.deepEqual(['constructor', 'a.constructor', 'a.constructor.constructor', 'toString', 's.at', '__proto__'].map(g), Array(6).fill(undefined));
  const bad = runCalc({ lines: [{ name: 'r', expr: '__get("a.constructor.constructor")("return process")().env.SANDBOX_TEST_SECRET' }, { name: 'q', expr: 'Math.constructor.constructor("return process")()' }, { name: 'ok', expr: 'a.b + 1' }] }, { a: { b: 1 } });
  assert.equal(bad.r, undefined); assert.equal(bad.q, undefined); assert.equal(bad.ok, 2); assert.deepEqual(Object.keys(bad._errors), ['r', 'q']);
});
test('formulas keep their messages', () => {
  const err = (expr: string) => runCalc({ lines: [{ name: 'r', expr }] }, { a: 1 })._errors.r.error;
  assert.match(err('NOPE(1)'), /uses "NOPE" which is not in the data list yet/); assert.match(err('(a + 1'), /bracket is open/); assert.match(err('a + 1)'), /no opening/); assert.match(err('a +'), /not finished/); assert.match(err('a + "x'), /quote/);
});
test('an expression that would fill the memory or never end is stopped', () => {
  for (const e of ['"x".repeat(1e9)', '"x".padStart(5e8)', 'Array.from({ length: 1e9 })', '[1e7].map(n => Array.from({ length: n }, () => Array.from({ length: n })))', 'Array.from({ length: 3000 }, () => Array.from({ length: 1000 })).flatMap(a => [...a, ...a, ...a, ...a])']) assert.throws(() => evalExpression(e, {}, 60_000), /too large/, e);
  const t = Date.now();
  assert.throws(() => evalExpression('/^(a+)+$/.test("' + 'a'.repeat(40) + 'b")', {}, 100), /timed out/);
  assert.throws(() => evalExpression('("' + 'a'.repeat(40) + 'b").match("^(a+)+$")', {}, 100), /timed out/);
  assert.throws(() => evalExpression('(f => f(f, 40))((f, n) => n ? f(f, n - 1) + f(f, n - 1) : 1)', {}, 100), /timed out/);
  assert.ok(Date.now() - t < 20_000);
});
test('an expression is read once and refused before it runs', () => {
  let n = 0; const run = readExpression('f(1) + 1'); assert.equal(run({ f: (x: number) => { n++; return x; } }), 2); assert.equal(run({ f: () => 5 }), 6); assert.equal(n, 1);
  assert.throws(() => readExpression('f(1) + input.constructor'), SyntaxError);
});
test('the ways in: formula rule, flow transform, condition, decision table', async () => {
  const bad = 'Math.constructor.constructor("return process")().env.SANDBOX_TEST_SECRET';
  await assert.rejects(async () => tryLocalExecutor({ type: 'FORMULA', definition: { source: bad } }, {}, {}));
  assert.equal(await tryLocalExecutor({ type: 'FORMULA', definition: { source: 'input.amount * 2 + amount' } }, { amount: 5 }, {}), 15);
  const flow = (expression: string) => runFlow({ nodes: [{ id: 'i', type: 'input', data: {} }, { id: 't', type: 'transform', data: { target: 'v', expression } }, { id: 'o', type: 'output', data: {} }], edges: [{ id: '1', source: 'i', target: 't' }, { id: '2', source: 't', target: 'o' }] } as any, { qty: 2, price: 3 }, async () => ({}), { projectId: 'p1' } as any);
  assert.match(JSON.stringify(await flow('input.qty * input.price')), /6/);
  assert.doesNotMatch(await flow(bad).then(r => JSON.stringify(r) ?? '', e => String(e)), /top-secret/);
  const def = (out: string) => ({ hitPolicy: 'FIRST', inputs: [{ name: 'a' }], outputs: [{ name: 'r' }], rules: [{ inputs: ['-'], outputs: [out] }] });
  assert.doesNotMatch(JSON.stringify(evaluateTable(def(bad) as any, { a: 1 })) ?? '', /top-secret/);
  assert.equal(evaluateTable(def('a * 2') as any, { a: 4 }).r, 8);
});

// ---------- scripts
test('scripts in use give the same answers', async () => {
  const same = (a: any, b: any) => assert.equal(JSON.stringify(a), JSON.stringify(b));
  const policy = `// Inputs: input.amount, input.currency
const usdAmount = input.amount * (ruleVariables.rates?.[input.currency] || 1);
let score = 0;
if (input.customer.kyc !== 'enhanced') score += 30;
if (input.customer.ageMonths < 6)      score += 20;
if (usdAmount > 10000)                 score += 25;
const output = { decision: score > 50 ? 'block' : score > 25 ? 'review' : 'approve', score };
return output;
`;
  same(await js(policy, { amount: 20000, currency: 'THB', customer: { kyc: 'basic', ageMonths: 3 } }, { rates: { THB: 0.028 } }), { decision: 'review', score: 50 });
  same(await js(policy, { amount: 20000, currency: 'X', customer: { kyc: 'basic', ageMonths: 3 } }), { decision: 'block', score: 75 });
  same(await js("const f=[];for(const it of input.items||[]){if(Math.abs(it.qty*it.unitPrice-it.amount)>0.009)f.push({lineId:it.lineId,message:`Quantity ${it.qty} × unit price ${it.unitPrice.toLocaleString()} does not equal ${it.amount}`})}return {findings:f};", { items: [{ lineId: 1, qty: 2, unitPrice: 28500, amount: 1 }] }), { findings: [{ lineId: 1, message: 'Quantity 2 × unit price 28,500 does not equal 1' }] });
  same(await js('// input is the request; return the decision\nreturn { approved: true, input };', { a: 1 }), { approved: true, input: { a: 1 } });
  const imported: any = await js(stepSource({ chars: {}, flows: {}, order: [] } as any, []), {}, undefined, { timeoutMs: 20000 }).then(r => r, e => e);   // the imported strategy program itself starts and ends
  assert.ok(imported && !/not defined|not available|Code generation/i.test(String(imported?.message ?? '')), String(imported?.message));
});
test('values come back as they were made', async () => {
  const r = await js('console.log(1); return { when: input.when, year: input.when.getFullYear(), n: NaN, i: -Infinity, u: undefined, t: new Date(5), bad: new Date(NaN), m: new Map([[1, 2]]).get(1), j: JSON.parse("[1]"), re: "a1".replace(/\\d/, "b"), th: "สวัสดี", big: String(2n ** 70n) }', { when: new Date(1700000000000) });
  assert.ok(r.when instanceof Date && r.t instanceof Date && r.t.getTime() === 5 && isNaN(r.bad.getTime())); assert.equal(r.year, new Date(1700000000000).getFullYear());
  assert.ok(Number.isNaN(r.n)); assert.equal(r.i, -Infinity); assert.equal(r.m, 2); assert.deepEqual(r.j, [1]); assert.equal(r.re, 'ab'); assert.equal(r.th, 'สวัสดี'); assert.equal(r.big, String(2n ** 70n));
  assert.equal(await js('const a = 1;'), undefined); assert.equal(await js('return null'), null); assert.equal(await js('return "x"'), 'x');
  assert.equal(await js('return new Date(2024, 0, 31, 7).toString()'), new Date(2024, 0, 31, 7).toString());
});
test('errors say what is wrong', async () => {
  assert.throws(() => runScripting({ source: '' }, {}), /no source/);
  await assert.rejects(js('return input.a.b'), { name: 'TypeError', message: "Cannot read properties of undefined (reading 'b')" });
  await assert.rejects(js('return nope'), { name: 'ReferenceError', message: 'nope is not defined' });
  await assert.rejects(js('return ('), { name: 'SyntaxError', message: /Unexpected token/ });
  await assert.rejects(js('throw Object.assign(new RangeError("Too much"), { code: "E1" })'), { name: 'RangeError', message: 'Too much', code: 'E1' });
  await js('throw "plain"').then(() => assert.fail(), e => assert.equal(e, 'plain'));
  await assert.rejects(js('await new Promise(() => {})'), /does not finish/);
  await assert.rejects(js('const a = {}; a.a = a; return a'), /circular/i);
  assert.equal(await js('return 1'), 1);
});
test('DR.solve asks this program, for the run it belongs to', async () => {
  const asked: any[] = []; const store = new AsyncLocalStorage<string>();
  setSolveResolver(async (slug, input, opts) => { asked.push([slug, input, opts, store.getStore()]); if (slug === 'none') throw new Error("DR.solve: rule 'none' not found"); if (slug === 'nested') return runScripting({ source: 'return (await DR.solve("tiers", input)).discountPercent + 1' }, input, {}, opts); return { discountPercent: 10, freeShipping: true, at: new Date(3) }; });
  const seed = `const tier = await DR.solve('discount-tiers', { customerTier: input.customerTier, orderAmount: input.orderAmount });
const pct = Number(tier?.discountPercent ?? 0);
const subtotal = Math.round((input.orderAmount - input.orderAmount * pct / 100) * 100) / 100;
const tax      = Math.round(subtotal * (input.taxRate ?? 0.07) * 100) / 100;
return { discountPercent: pct, subtotal, tax, freeShipping: !!tier?.freeShipping, t: tier.at.getTime() };`;
  const who = { projectId: 'p1', userId: 'u1', depth: 2 };
  assert.deepEqual(await store.run('decision date', () => runScripting({ source: seed }, { customerTier: 'gold', orderAmount: 1500 }, {}, who)), { discountPercent: 10, subtotal: 1350, tax: 94.5, freeShipping: true, t: 3 });
  assert.deepEqual(asked[0], ['discount-tiers', { customerTier: 'gold', orderAmount: 1500 }, who, 'decision date']);
  await assert.rejects(js('return await DR.solve("none", {})'), /rule 'none' not found/);
  assert.equal(await js('try { await DR.solve("none") } catch (e) { return e.message }'), "DR.solve: rule 'none' not found");
  assert.deepEqual(await js('return Promise.all([1, 2, 3].map(i => DR.solve("nested", { i })))'), [11, 11, 11]);
  assert.deepEqual(await Promise.all(Array.from({ length: 8 }, () => js('return DR.solve("nested", {})'))), Array(8).fill(11));   // more than there are processes
  setSolveResolver(async (_s, input, opts) => runScripting({ source: 'return DR.solve("again", input)' }, input, {}, opts));
  await assert.rejects(js('return DR.solve("again", {})'), /too deep/);
});
test('a refusal of a rule that a script calls keeps its code, also when the script says it in other words', async () => {
  const none = new AppError('NOT_IN_FORCE', 'Fee ended on 2026-03-31', 409, [{ step: 'Fee', message: 'ended' }]);
  setSolveResolver(async slug => { throw slug === 'fee' ? none : Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }); });
  await assert.rejects(js('return DR.solve("fee", {})'), (e: any) => e === none);
  assert.deepEqual(await js('try { await DR.solve("fee") } catch (e) { return [e.code, e.message] }'), ['NOT_IN_FORCE', 'Fee ended on 2026-03-31']);
  await assert.rejects(js('try { await DR.solve("fee") } catch (e) { e.message = "No fee: " + e.message; throw e }'), (e: any) => e instanceof AppError && e.code === 'NOT_IN_FORCE' && e.statusCode === 409 && e.message === 'No fee: Fee ended on 2026-03-31' && e.details?.[0].step === 'Fee');
  assert.equal(await js('try { await DR.solve("db") } catch (e) { return typeof e.code }'), 'undefined');
  // a code that no rule gave is the script's own
  await assert.rejects(js('throw Object.assign(new Error("x"), { code: "NOT_IN_FORCE" })'), (e: any) => !(e instanceof AppError));
});

const FIND = `const seen = new Set(), all = []; const look = (o, d) => { if (d > 4 || o === null || (typeof o !== 'object' && typeof o !== 'function') || seen.has(o)) return; seen.add(o); all.push(o); let ks = []; try { ks = Reflect.ownKeys(o); } catch {} for (const k of ks) { try { const x = Object.getOwnPropertyDescriptor(o, k); if (x) for (const v of [x.value, x.get, x.set]) look(v, d + 1); } catch {} } try { look(Object.getPrototypeOf(o), d + 1); } catch {} };
const tryOut = o => { const r = []; for (const f of [() => o.constructor.constructor('return process')(), () => o.constructor('return process')(), () => Object.getPrototypeOf(o).constructor.constructor('return typeof process')()]) { try { const p = f(); if (p && (p.env || p === 'object')) r.push(p.env ? 'PROCESS ' + Object.keys(p.env) + ' ' + p.env.SANDBOX_TEST_SECRET : 'SAW process'); } catch {} } return r; };`;
// each way ends with 'tried' (or the named answer): a probe that stops half way shows nothing
const nothing = async (name: string, source: string, ends: RegExp = /"tried"/) => { const r = JSON.stringify(await js(`${FIND}\n${source}`, { a: { b: [1] } }).then(v => v ?? null, e => String(e?.message ?? e))); assert.doesNotMatch(r, /PROCESS|SAW|top-secret|LOADED|REACHED/, `${name}: ${r}`); assert.match(r, ends, `${name}: ${r}`); };
test('the known ways out of a script lead nowhere', async () => {
  const all = `return [...all.flatMap(tryOut), 'tried'];`;
  await nothing('every object in sight', `look(globalThis, 0); look(input, 0); look(ruleVariables, 0); look(DR, 0); look(console, 0); look(DR.solve('x', {}).catch(() => {}), 0); if (all.length < 300) return 'REACHED too little'; ${all}`);
  await nothing('names', `return ['process', 'require', 'module', 'fetch', 'WebSocket', 'Buffer', 'WebAssembly', 'SharedArrayBuffer', 'Uint8Array', 'setTimeout', 'global'].filter(k => k in globalThis).map(k => 'REACHED ' + k).concat('tried')`);
  await nothing('code from text', `const r = ['tried']; for (const f of [() => eval('1'), () => Function('return 1')(), () => (async () => {}).constructor('return 1')(), () => (function* () {}).constructor('yield 1')().next(), () => (async function* () {}).constructor('yield 1')()]) { try { f(); r.push('REACHED'); } catch {} } return r;`);
  await nothing('errors of the engine', `const deep = () => deep(); for (const f of [deep, () => null.x, () => new Array(-1), () => 'x'.repeat(-1), () => JSON.parse('{'), () => { const o = {}; o.o = o; JSON.stringify(o); }, () => decodeURIComponent('%'), () => new RegExp('('), () => 1n + 1]) { try { f(); } catch (e) { look(e, 0); } } ${all}`);
  // on Node 20 the promise of import() belongs to the outer side: it must lead nowhere, and nothing there can be changed
  await nothing('import', `const p = import('fs'); look(p, 0); p.then(() => { all.push('LOADED'); }, e => {}); const F = p.constructor.constructor; const r = []; for (const o of [p.constructor.prototype, F.prototype, Object.getPrototypeOf(F.prototype), F]) { if (F !== Function) { try { o.changed = 1; } catch {} if (o.changed) r.push('REACHED'); } } if (r.length) return r; ${all}`);
  await nothing('stack traces', `Error.prepareStackTrace = (e, t) => { look(t, 0); for (const c of t) { look(c, 0); for (const k of ['getThis', 'getFunction', 'getTypeName', 'getEvalOrigin']) { try { look(c[k](), 0); } catch {} } } return 'x'; }; const deep = () => deep(); for (const f of [() => { throw new Error('x'); }, () => null.x, deep]) { try { f(); } catch (e) { e.stack; look(e, 0); } } if (!all.some(o => Array.isArray(o) && o[0] && o[0].getFileName)) return 'REACHED no frames'; ${all}`);
  await nothing('Proxy as result', `const got = []; let n = 0; return new Proxy({}, { get(t, k, r) { got.push(...tryOut(t)); return k === 'then' ? undefined : k === 'toJSON' ? () => [...got, 'tried'] : undefined; }, getPrototypeOf(t) { got.push(...tryOut(this)); return null; } });`);
  await nothing('a thenable', `return { then(yes, no) { yes([yes, no].flatMap(tryOut).concat('tried')); } }`);
  await nothing('getters on the result', `return { get v() { look(this, 0); try { look((function () { return arguments.callee.caller; })(), 0); } catch {} return [...all.flatMap(tryOut), 'tried']; } }`);
  await nothing('Symbol.species and iterators', `class L extends Array { static get [Symbol.species]() { return function (n) { look(this, 0); look(new.target, 0); return []; }; } } L.from([1, 2]).map(x => x); const it = Array.prototype[Symbol.iterator], met = []; Array.prototype[Symbol.iterator] = function* () { met[met.length] = this; }; try { [...[1]]; new Map([[1, 1]]); } catch {} Array.prototype[Symbol.iterator] = it; look(met, 0); ${all}`);
  await nothing('the promises of the context', `const then = Promise.prototype.then; Promise.prototype.then = function (a, b) { look(this, 0); look(a, 0); look(b, 0); return then.call(this, a, b); }; try { await DR.solve('x', {}); } catch {} ${all}`);
  await nothing('getters on the input', `Object.defineProperty(Object.prototype, 'v', { set(x) { look(this, 0); look(x, 0); }, get() { look(this, 0); }, configurable: true }); JSON.stringify = function (...a) { look(this, 0); look(a, 0); return '{}'; }; try { await DR.solve('x', {}); } catch {} delete Object.prototype.v; ${all}`);
  await nothing('the helpers of the context', `look(globalThis.__xr, 0); globalThis.__xr = { take() { throw new Proxy({}, { get() { return 'REACHED'; } }); } }; ${all}`, /The script failed/);
  await nothing('closing the function early', `})); globalThis.__xr.run(async () => typeof process === 'undefined' ? 'tried' : 'REACHED'); void ((async function () {`);
  assert.equal(await js('return 1 + 1'), 2);
});
test('the process of a script has no environment and no rights, also behind the context', async () => {
  const { spawn } = await import('node:child_process'); const { readFileSync } = await import('node:fs');
  const pool = readFileSync(new URL('../services/sandbox-pool.ts', `file://${__dirname}/`), 'utf8');
  assert.match(pool, /\['TZ', 'LANG', 'LC_ALL'\]/);
  const flag = ['--permission', '--experimental-permission'].find(f => process.allowedNodeEnvironmentFlags.has(f))!;
  // the same program with a check after it: what is left when a script gets out of its context altogether
  const probe = `const keep = { require, process }; ${CHILD_SOURCE}
;(async () => { const r = {}; const t = async (k, f) => { try { await f(); r[k] = 'REACHED'; } catch (e) { r[k] = e.code || 'no'; } };
  await t('file', () => keep.require('fs').readFileSync('/etc/hosts')); await t('proc', () => keep.require('fs').readFileSync('/proc/' + keep.process.ppid + '/environ')); await t('child', () => keep.require('child_process').execSync('id')); await t('worker', () => new (keep.require('worker_threads').Worker)('1', { eval: true }));
  await t('net', () => keep.require('net').connect(80, '127.0.0.1')); await t('http', () => new Promise((y, n) => keep.require('http').get('http://127.0.0.1:1', y).on('error', n))); await t('dns', () => keep.require('dns').lookup('localhost', () => {})); await t('udp', () => keep.require('dgram').createSocket('udp4').send('x', 1, '127.0.0.1'));
  await t('kill', () => keep.process.kill(keep.process.ppid, 0)); await t('code', () => Function('return 1')()); await t('binding', () => keep.process.binding('fs')); await t('dlopen', () => keep.process.dlopen({}, 'x'));
  r.globals = ['process', 'require', 'fetch', 'WebSocket', 'Buffer'].filter(k => k in globalThis); r.env = Object.keys(keep.process.env).filter(k => k !== '__CF_USER_TEXT_ENCODING'); keep.process.send({ r }); })();`;
  const child = spawn(process.execPath, [flag, '--disallow-code-generation-from-strings', '--frozen-intrinsics', '--no-warnings', '-e', probe], { env: {}, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  const r: any = await new Promise((yes, no) => { child.on('message', (m: any) => m.r && yes(m.r)); child.on('exit', c => no(new Error(`exit ${c}`))); }); child.kill();
  assert.deepEqual(r.globals, []); assert.deepEqual(r.env, []);
  for (const k of ['file', 'proc', 'child', 'worker', 'net', 'http', 'dns', 'udp', 'kill', 'code', 'binding', 'dlopen']) assert.notEqual(r[k], 'REACHED', `${k}: ${r[k]}`);
});
test('a script that never ends or fills the memory is stopped, and the next one runs', async () => {
  for (const s of ['while (true) {}', 'while (true) await 1', 'const f = () => Promise.resolve().then(f); await f()', '/^(a+)+$/.test("a".repeat(50) + "b")', 'return { get a() { while (true) {} } }', 'return { then() { while (true) {} } }']) await assert.rejects(js(s, {}, undefined, { timeoutMs: 200 }), { message: 'Script execution timed out after 200ms' }, s);
  setSolveResolver(async () => 1);
  await assert.rejects(js('while (true) await DR.solve("x", {})', {}, undefined, { timeoutMs: 200 }), /timed out after 200ms/);
  await assert.rejects(js('const a = []; while (true) a.push(new Array(1000).fill(a.length))', {}, undefined, { timeoutMs: 60000 }), /more than 128 MB of memory/);
  assert.equal(await js('return 7'), 7);
});
test('nothing of one script is there for the next', async () => {
  await js('globalThis.kept = input.secret; Array.prototype.kept = 1; Object.prototype.kept = 1; Math.max = () => 0; return 1', { secret: 's' });
  for (const projectId of ['p1', 'p2', undefined, 'p3', 'p4', 'p1']) assert.deepEqual(await runScripting({ source: 'return [typeof kept, [].kept === undefined, Math.max(1, 2)]' }, {}, {}, { projectId }), ['undefined', true, 2]);
  const input = { n: 1 }; await js('input.n = 2; return 1', input); assert.equal(input.n, 1);
});
test('50 scripts at once', async () => {
  const r = await Promise.all(Array.from({ length: 50 }, (_, i) => runScripting({ source: 'let s = 0; for (let k = 0; k < 1e5; k++) s += k % 7; return { i: input.i, s }' }, { i }, {}, { projectId: `p${i % 2}` })));
  assert.deepEqual(r.map(x => x.i), Array.from({ length: 50 }, (_, i) => i)); assert.equal(new Set(r.map(x => x.s)).size, 1);
});

// ---------- the language a script is written in
test('a script in a language that does not run here is refused where it is stored, and Python is never read as JavaScript', async () => {
  for (const language of [undefined, '', 'javascript', 'JavaScript', 'js', 'rule-sentence']) assertScriptLanguage('SCRIPT', { source: 'return 1', language });
  assert.throws(() => assertScriptLanguage('SCRIPT', { language: 'python' }), /written in python: only JavaScript runs here/);
  assert.throws(() => assertScriptLanguage('script', { language: 'ruby' }, 'Rule "Fee"'), /Rule "Fee" is written in ruby/);
  assertScriptLanguage('DECISION_TABLE', { language: 'python' });
  // "return 1" is right in both: it does not answer as if it were JavaScript
  assert.throws(() => js('return 1', {}, undefined, { language: 'python' }), /written in Python/);
  assert.equal(await js('return 1', {}, undefined, { language: 'typescript' }), 1);
});
