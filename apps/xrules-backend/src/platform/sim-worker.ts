// One simulation thread: compiles the topic twice (version A and version B, the overrides the run resolved),
// then decides each slice it is sent both ways and sends back only what the slice adds up to.
import { parentPort, workerData } from 'node:worker_threads';
import { aggregateSlice, type SimSpec } from './sim-agg.js';
import { rehearsed } from './reach-out.js';

const spec = workerData as SimSpec & { by?: string };
let ready: Promise<[any, any]> | null = null;

parentPort!.on('message', async (m: { id: number; rows: any[]; base: number }) => {
  try {
    ready ||= (async () => { const { compileTopic } = await import('./topic-run.js'); return Promise.all([compileTopic(spec.topicId, { overrides: spec.overridesA, plan: spec.planA || undefined, day: spec.decisionDate, limits: spec.limits }), compileTopic(spec.topicId, { overrides: spec.overridesB, plan: spec.planB || undefined, day: spec.decisionDate, limits: spec.limits })]); })();
    const left = new Set<string>(); const [A, B] = (await ready).map(c => rehearsed(c, { projectId: c.topic.projectId, userId: spec.by }, left));
    parentPort!.postMessage({ id: m.id, result: { ...await aggregateSlice(spec, A, B, m.rows, m.base), notPerformed: [...left] } });
  } catch (e: any) {
    parentPort!.postMessage({ id: m.id, error: String(e?.message || e) });
  }
});
