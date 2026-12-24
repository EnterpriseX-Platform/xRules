// One batch thread: compiles the topic once (the versions and limits the main thread resolved, so every thread runs the same
// ones), then decides the rows it is sent. Nothing is written from here; the main thread writes in bulk.
import { parentPort, workerData } from 'node:worker_threads';
import { decideRows, type BatchSetup } from './batch.js';

const setup = workerData as BatchSetup;
let ready: Promise<any> | null = null;

parentPort!.on('message', async (m: { id: number; rows: any[]; base: number }) => {
  try {
    ready ||= (await import('./topic-run.js')).compileTopic(setup.topicId, { plan: setup.plan, limits: setup.limits });
    const c = await ready;
    parentPort!.postMessage({ id: m.id, results: await decideRows(c, setup, m.rows, m.base) });
  } catch (e: any) {
    parentPort!.postMessage({ id: m.id, error: String(e?.message || e) });
  }
});
