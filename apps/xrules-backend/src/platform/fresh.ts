// The server remembers for some seconds what it just read (a flow, the data fields of a project, what a product step loaded), so that calls do not
// read it again and again. The result of a test case is kept with the content it ran on, so its run looks in none of these memories: it reads
// everything itself, once, also what another copy of the server saved a moment ago. This is the one place that says so: a short memory that a
// draft run can reach is looked up through memoryOf().
import { AsyncLocalStorage } from 'node:async_hooks';

const run = new AsyncLocalStorage<Map<object, Map<string, any>>>();
/** Run this with memories of its own, empty at the start; inside such a run it is part of that one. */
export const freshly = <T>(fn: () => T): T => (run.getStore() ? fn() : run.run(new Map(), fn));
export const isFresh = () => !!run.getStore();
/** The memory to look in and to write to: the one of the server, or the one of this run. */
export function memoryOf<V>(server: Map<string, V>): Map<string, V> {
  const own = run.getStore(); if (!own) return server;
  let m = own.get(server); if (!m) own.set(server, m = new Map()); return m;
}
