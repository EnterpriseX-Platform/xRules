// What the separate script process runs (see sandbox-pool.ts). It is handed over as text on the command line, so the
// process needs no right to read a file, the same in a build and in development. Plain JavaScript, no back quotes.
// Only texts go in and out of the context a script runs in: no object of this side is ever visible there.

/** Inside the context, before the script: the words a script may use, and how its answer becomes a text. */
const INSIDE = String.raw`(() => {
  'use strict';
  const { parse, stringify } = JSON, D = Date, P = Promise, M = Map, S = String, own = Object.prototype.hasOwnProperty;
  // memory outside the limit of the process, and callbacks that run when no script does
  for (const k of ['ArrayBuffer', 'SharedArrayBuffer', 'Atomics', 'DataView', 'Int8Array', 'Uint8Array', 'Uint8ClampedArray', 'Int16Array', 'Uint16Array',
    'Int32Array', 'Uint32Array', 'Float16Array', 'Float32Array', 'Float64Array', 'BigInt64Array', 'BigUint64Array', 'WebAssembly', 'FinalizationRegistry', 'WeakRef']) delete globalThis[k];
  // JSON, with dates and numbers that JSON has no word for kept as they are
  const enc = v => stringify(v, function (k, x) {
    const o = this[k];
    return o instanceof D ? { '\u0000d': +o } : typeof x === 'number' && !(x - x === 0) ? { '\u0000n': S(x) } : x;
  });
  const dec = t => (t.includes('\\u0000') ? parse(t, (k, x) => (x && typeof x === 'object' ? own.call(x, '\u0000d') ? new D(x['\u0000d'] ?? NaN) : own.call(x, '\u0000n') ? Number(x['\u0000n']) : x : x)) : parse(t));
  const fail = e => {
    try { return enc(e && typeof e === 'object' && 'message' in e ? { error: { ...e, name: S(e.name), message: S(e.message) } } : { thrown: e, isThrown: true }); }
    catch { return '{"error":{"message":"The script failed"}}'; }
  };
  const start = dec(globalThis.__xr); let n = 0, done = null, asked = []; const waits = new M();
  globalThis.input = start.input; globalThis.ruleVariables = start.vars;
  globalThis.console = { log() {} };
  globalThis.DR = { solve: async (slug, input) => { const id = ++n; const text = enc({ v: input }); asked.push({ id, slug: S(slug), input: text }); return new P((yes, no) => waits.set(id, [yes, no])); } };
  globalThis.__xr = {
    run(f) { f().then(v => { done = enc({ v }); }).catch(e => { done = fail(e); }); },
    answer(t) { const a = dec(t), w = waits.get(a.id); if (!w) return; waits.delete(a.id); if (a.error === undefined) return w[0](a.v); const e = new Error(a.error); if (a.code) e.code = a.code; w[1](e); },
    take() { const t = stringify({ done, asked, waits: waits.size }); asked = []; return t; },
  };
})()`;

/** The process itself. */
export const CHILD_SOURCE = String.raw`'use strict';
(() => {
  const { Script, createContext } = require('node:vm'), { isNativeError } = require('node:util').types;
  const proc = process, send = proc.send.bind(proc), exit = proc.exit.bind(proc), now = Date.now;
  // The permission flags take away files, processes, workers and addons. The network has no such flag on Node 20:
  // what could open a connection is taken away here.
  const no = () => { throw new Error('Not available'); };
  const net = require('node:net'), udp = require('node:dgram'), dns = require('node:dns');
  net.Socket.prototype.connect = no; net.Server.prototype.listen = no;
  for (const k of ['bind', 'connect', 'send']) udp.Socket.prototype[k] = no;
  for (const d of [dns, dns.promises]) for (const k of Object.keys(d)) if (typeof d[k] === 'function') try { d[k] = no; } catch {}
  proc.on('disconnect', () => exit(0)); proc.on('unhandledRejection', () => {}); proc.on('uncaughtException', () => exit(1));
  for (const k of ['binding', '_linkedBinding', 'dlopen', 'getBuiltinModule', 'mainModule', 'kill', '_kill', 'abort', 'reallyExit', 'chdir', 'report'])
    try { Object.defineProperty(proc, k, { value: k === 'reallyExit' ? proc[k] : undefined, writable: false, configurable: false, enumerable: false }); } catch {}
  for (const k of ['process', 'require', 'module', 'exports', '__filename', '__dirname', 'Buffer', 'fetch', 'WebSocket', 'EventSource', 'Request', 'Response', 'Headers', 'navigator', 'WebAssembly', 'BroadcastChannel', 'MessageChannel', 'global'])
    try { delete globalThis[k]; } catch {}

  const inside = new Script(` + JSON.stringify(INSIDE) + String.raw`, { filename: 'xrules.js' }), take = new Script('__xr.take()'), answer = new Script('__xr.answer(__xrIn)');
  let job = null;
  const report = m => { send({ id: job.id, ...m }); if (m.done !== undefined || m.error) job = null; };
  // read without running anything of a value the script may have thrown itself
  const isTimeout = e => isNativeError(e) && (Object.getOwnPropertyDescriptor(e, 'code') || {}).value === 'ERR_SCRIPT_EXECUTION_TIMEOUT';
  // every step of a script runs inside the time it has left, its promises too
  const step = script => {
    const t = now(); let ok = true, out;
    const enter = s => s.runInContext(job.ctx, { timeout: Math.max(1, job.left), displayErrors: false });
    try { enter(script); out = enter(take); } catch (e) { ok = false; if (isTimeout(e)) job.left = 0; }
    job.left -= now() - t;
    if (job.left <= 0) return report({ error: 'Script execution timed out after ' + job.timeout + 'ms', spoiled: true });
    if (!ok || typeof out !== 'string') return report({ error: 'The script failed', spoiled: true });
    let r; try { r = JSON.parse(out); } catch { return report({ error: 'The script failed', spoiled: true }); }
    if (r.done === null && !r.waits) return report({ error: 'The script does not finish: it waits for something that never comes', spoiled: true });
    report({ asked: r.asked, ...(r.done !== null && { done: r.done }) });
  };
  proc.on('message', m => {
    if (m.source !== undefined) {
      const world = Object.create(null); world.__xr = m.input;
      job = { id: m.id, left: m.timeout, timeout: m.timeout, ctx: createContext(world, { name: 'xrules', microtaskMode: 'afterEvaluate', codeGeneration: { strings: false, wasm: false } }), world };
      let script;
      try { script = new Script('__xr.run((async function() {\n' + m.source + '\n}))', { filename: 'rule.js', lineOffset: -1 }); }
      catch (e) { return report({ error: String(e.message), name: 'SyntaxError' }); }
      try { inside.runInContext(job.ctx, { timeout: 3000, displayErrors: false }); } catch { return report({ error: 'The input of the script could not be read', spoiled: true }); }
      return step(script);
    }
    if (!job || m.id !== job.id) return;
    job.world.__xrIn = m.answer; step(answer);
  });
  send({ ready: true });
})()`;
