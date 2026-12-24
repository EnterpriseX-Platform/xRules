// What a Cache step of a flow keeps for a while, for example a bureau answer that was paid for. Every copy of the server reads the same
// values, and they are still there after a release. The content is stored encrypted, because it is often about a person.
// A simulation and the run of a test case keep theirs in memory, apart from each other and from the calls.
import { createHash } from 'node:crypto';
import { prisma } from '../config/database.js';
import { isFresh, memoryOf } from './fresh.js';
import { rehearsing } from './reach-out.js';

const MEMORY = new Map<string, { until: number; v: any }>();
const LONGEST = 366 * 86_400_000;
const idOf = (key: string) => createHash('sha256').update(key).digest('hex');
const shared = () => !rehearsing() && !isFresh();
const secret = () => import('../services/connections.service.js');

/** Keep a value under a key. A store that cannot be reached never fails the decision: this copy then remembers the value itself. */
export async function keepValue(key: string, projectId: string, v: any, seconds: number) {
  const until = Date.now() + Math.min(Math.max(seconds, 1) * 1000, LONGEST); const value = v === undefined ? null : v;
  if (shared()) try {
    const row = { projectId, value: (await secret()).encrypt(JSON.stringify(value)), expiresAt: new Date(until) }; const id = idOf(key);
    await prisma.keptValue.upsert({ where: { id }, create: { id, ...row }, update: row }); return;
  } catch (e: any) { console.error('[cache step] kept in this copy only:', e?.message || e); }
  const own = memoryOf(MEMORY); own.set(key, { until, v: value }); if (own.size > 5000) own.delete(own.keys().next().value as string);
}
/** The value under a key, while its time lasts. */
export async function keptValue(key: string): Promise<{ v: any } | null> {
  if (shared()) try {
    const row = await prisma.keptValue.findUnique({ where: { id: idOf(key) } });
    if (row && row.expiresAt > new Date()) return { v: JSON.parse((await secret()).decrypt(row.value)) };
  } catch (e: any) { console.error('[cache step] not read:', e?.message || e); }
  const c = memoryOf(MEMORY).get(key); return c && c.until > Date.now() ? { v: c.v } : null;
}

export const clean = () => prisma.keptValue.deleteMany({ where: { expiresAt: { lt: new Date() } } });
let timer: NodeJS.Timeout | null = null;
export function startCleaner() { if (timer) return; const go = () => { clean().catch(e => console.error('[cache step] clean-up', e?.message || e)); }; go(); timer = setInterval(go, 3_600_000); timer.unref?.(); }
