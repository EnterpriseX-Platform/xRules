// One simulation thread: compiles the topic twice (version A and version B, the overrides the run resolved),
// then decides each slice it is sent both ways and sends back only what the slice adds up to.
import { parentPort, workerData } from 'node:worker_threads';
import { aggregateSlice, type SimSpec } from './sim-agg.js';

const spec = workerData as SimSpec;
let ready: Promise<[any, any]> | null = null;

parentPort!.on('message', async (m: { id: number; rows: any[]; base: number }) => {
  try {
    ready ||= (async () => { const { compileTopic } = await import('./topic-run.js'); return Promise.all([compileTopic(spec.topicId, { overrides: spec.overridesA, plan: spec.planA || undefined }), compileTopic(spec.topicId, { overrides: spec.overridesB, plan: spec.planB || undefined })]); })();
    const [A, B] = await ready;
    parentPort!.postMessage({ id: m.id, result: await aggregateSlice(spec, A, B, m.rows, m.base) });
  } catch (e: any) {
    parentPort!.postMessage({ id: m.id, error: String(e?.message || e) });
  }
});
