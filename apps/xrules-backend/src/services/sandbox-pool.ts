// Scripts written by users run in processes of their own: no environment, no files, no other processes, a memory
// limit, and killed when anything looks wrong. A few are kept warm. A process runs one script at a time, each in a new
// context, and serves one project only: another project gets another process.
import { AsyncLocalStorage } from 'node:async_hooks';
import { spawn, type ChildProcess } from 'node:child_process';
import { isMainThread } from 'node:worker_threads';
import { AppError } from '../utils/errors.js';
import { CHILD_SOURCE } from './sandbox-child.js';

const SIZE = isMainThread ? Math.max(1, Number(process.env.SCRIPT_PROCESSES) || 3) : 1;   // scripts at the same time
const KEEP = isMainThread ? Math.max(SIZE, Number(process.env.SCRIPT_KEPT) || 8) : 3;           // processes kept, idle or waiting for a rule
const MEMORY_MB = Math.max(32, Number(process.env.SCRIPT_MEMORY_MB) || 128);
const NESTED = 2, MAX_LEVEL = 6;                     // a script that waits for another one keeps its process
const GRACE_MS = 5_000, WHOLE_MS = 300_000, MAX_RUNS = 1_000;

type Solve = (slugOrId: string, input: any) => Promise<any>;
type Job = { source: string; input: string; timeout: number; project: string; level: number; solve: Solve; inCaller: <T>(f: () => T) => T; done: (e: any, v?: any) => void };
type Proc = { child: ChildProcess; project?: string; ready: boolean; waiting?: boolean; runs: number; job: Job | null; id: number; timer?: NodeJS.Timeout; whole?: NodeJS.Timeout };

const procs = new Set<Proc>(); const queue: Job[] = []; const LEVEL = new AsyncLocalStorage<number>();
let nextId = 0;

// JSON, with dates and numbers that JSON has no word for kept as they are (the other half is in sandbox-child.ts)
const DAY = '\u0000d', NUM = '\u0000n';
const encode = (v: any) => JSON.stringify(v, function (this: any, k, x) {
  const o = this[k]; return o instanceof Date ? { [DAY]: +o } : typeof x === 'number' && !Number.isFinite(x) ? { [NUM]: String(x) } : x;
});
const decode = (t: string) => (/\\u0000|__proto__/.test(t) ? JSON.parse(t, function (this: any, k, x) {
  if (k === '__proto__') return undefined;
  return x && typeof x === 'object' ? (Object.hasOwn(x, DAY) ? new Date(x[DAY] ?? NaN) : Object.hasOwn(x, NUM) ? Number(x[NUM]) : x) : x;
}) : JSON.parse(t));

let flags: string[] | null = null;
function processFlags(): string[] {
  if (flags) return flags;
  const permission = ['--permission', '--experimental-permission'].find(f => process.allowedNodeEnvironmentFlags.has(f));
  if (!permission) throw new Error('Scripts need Node 20 or later: this version cannot take rights away from a process');
  return flags = [permission, '--disallow-code-generation-from-strings', '--frozen-intrinsics', '--no-warnings', `--max-old-space-size=${MEMORY_MB}`, '--max-semi-space-size=8'];
}
function open(): Proc {
  // the time zone and language only: dates in a script read as they do in this program
  const env = Object.fromEntries(['TZ', 'LANG', 'LC_ALL'].filter(k => process.env[k]).map(k => [k, process.env[k]!]));
  const child = spawn(process.execPath, [...processFlags(), '-e', CHILD_SOURCE], { env, cwd: '/', stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true });
  const p: Proc = { child, ready: false, runs: 0, job: null, id: 0 };
  procs.add(p);
  child.on('message', m => onMessage(p, m as any));
  child.on('error', () => gone(p)); child.on('exit', () => gone(p));
  hold(p, false); return p;
}
/** An idle process does not keep this program running. */
function hold(p: Proc, on: boolean) { if (on) { p.child.ref(); p.child.channel?.ref(); } else { p.child.unref(); p.child.channel?.unref(); } }
function gone(p: Proc) {
  if (!procs.delete(p)) return;
  finish(p, new Error(p.ready ? `The script was stopped: it used more than ${MEMORY_MB} MB of memory` : 'The script could not be started'));
}
function drop(p: Proc) { procs.delete(p); p.child.kill('SIGKILL'); }

const running = (level: number) => { let n = 0; for (const p of procs) if (p.job?.level === level && (level || !p.waiting)) n++; return n; };
const taken = () => { let n = 0; for (const p of procs) if (p.job?.level === 0) n++; return n; };
function next() {
  for (let i = 0; i < queue.length;) {
    const job = queue[i];
    if (running(job.level) >= (job.level ? NESTED : SIZE) || (!job.level && taken() >= KEEP)) { i++; continue; }
    queue.splice(i, 1);
    const free = Array.from(procs).filter(p => !p.job);
    const warm = free.find(x => x.project === job.project) || free.find(x => x.project === undefined);
    if (!warm && free.length && procs.size >= KEEP) drop(free[0]);
    let p: Proc; try { p = warm || open(); } catch (e) { job.done(e); continue; }
    p.job = job; p.project = job.project; p.id = ++nextId; p.runs++; p.waiting = false; hold(p, true);
    p.whole = setTimeout(() => spoil(p, new Error(`The script ran longer than ${WHOLE_MS / 60_000} minutes with the rules it calls`)), WHOLE_MS);
    if (p.ready) begin(p); else p.timer = setTimeout(() => spoil(p, new Error('The script could not be started')), 30_000);
  }
}
function begin(p: Proc) { const j = p.job!; tell(p, { id: p.id, source: j.source, input: j.input, timeout: j.timeout }); }
function tell(p: Proc, m: object) {
  // the process keeps the time itself; this is for one that no longer answers
  clearTimeout(p.timer); p.timer = setTimeout(() => spoil(p, new Error(`Script execution timed out after ${p.job?.timeout}ms`)), (p.job?.timeout || 0) + GRACE_MS);
  p.child.send(m, () => {});
}
function finish(p: Proc, e: any, v?: any) {
  const job = p.job; clearTimeout(p.timer); clearTimeout(p.whole); p.job = null;
  if (procs.has(p)) { if (p.runs >= MAX_RUNS || procs.size > KEEP) drop(p); else hold(p, false); }
  if (job) { job.done(e, v); next(); }
}
function spoil(p: Proc, e: any) { drop(p); finish(p, e); }

/** What a script process says is text from outside: only the known shapes are read, only for the script it runs. */
function onMessage(p: Proc, m: any) {
  if (!m || typeof m !== 'object' || !procs.has(p)) return;
  if (m.ready === true && !p.ready) {
    p.ready = true; if (p.job) begin(p);
    if (procs.size < SIZE && !Array.from(procs).some(x => !x.job)) { try { open(); } catch { /* the next script opens one */ } }   // the next script finds one warm
    return;
  }
  const job = p.job; if (!job || m.id !== p.id) return;
  if (typeof m.error === 'string') { const e = Object.assign(new Error(m.error), m.name === 'SyntaxError' && { name: 'SyntaxError' }); return m.spoiled ? spoil(p, e) : finish(p, e); }
  clearTimeout(p.timer);
  const id = p.id;
  for (const a of Array.isArray(m.asked) ? m.asked : []) {
    const reply = (r: any) => { if (p.job === job && p.id === id && procs.has(p)) { p.waiting = false; tell(p, { id, answer: encode({ id: a.id, ...r }) }); } };
    const say = (e: any) => reply({ error: String(e?.message ?? e), ...(e instanceof AppError && { code: e.code }) });   // no code of a database or a connection
    if (typeof a?.input !== 'string') continue;
    job.inCaller(() => LEVEL.run(job.level + 1, async () => job.solve(String(a.slug), decode(a.input).v))).then(v => { try { reply({ v }); } catch (e) { say(e); } }, say);
  }
  if (typeof m.done !== 'string') { if (m.asked?.length) { p.waiting = true; next(); } return; }
  let r: any; try { r = decode(m.done); } catch (e) { return finish(p, e); }
  if (r?.isThrown) return finish(p, r.thrown ?? new Error('The script failed'));
  if (r?.error) { const { message, ...more } = r.error; return finish(p, Object.assign(new Error(String(message)), more)); }
  finish(p, null, r?.v);
}

export function runInProcess(source: string, input: any, vars: any, timeout: number, solve: Solve, project = ''): Promise<any> {
  return new Promise((yes, no) => {
    const level = LEVEL.getStore() ?? 0;
    if (level > MAX_LEVEL) throw new Error('DR.solve: rules call each other too deep');
    queue.push({ source, input: encode({ input, vars }), timeout, project, level, solve, inCaller: AsyncLocalStorage.snapshot() as Job['inCaller'], done: (e, v) => (e === null ? yes(v) : no(e)) });
    next();
  });
}
