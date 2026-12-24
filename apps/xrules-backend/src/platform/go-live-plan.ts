// A planned go-live of a release unit (units.ts keeps it beside the unit and makes the switch): which time may be planned, whether the
// plan still holds when its time comes, and what becomes of a plan that something else overtakes. Nobody is at the screen then, so
// what does not happen is kept beside the unit, in the change history, and told to the people of the project.
import { prisma } from '../config/database.js';
import { ValidationError } from '../utils/errors.js';
import { localStamp } from '../utils/stamp.js';
import { parseWhen } from '../utils/when.js';
import type { AuthUser } from '../middleware/auth.js';
import { assertStageOpen, pathOf, placeOf } from './promotion.js';

const MINUTE = 60_000;
/** Between choosing a time and sending it, or approving it, a few minutes may pass. */
const LEEWAY = 5 * MINUTE;
/** Longer than this after its time a plan is not carried out, and a release is not taken out for figures of then. */
const TOO_LATE = 60 * MINUTE;
export const tooLate = (at: string | Date) => Date.now() - +new Date(at) > TOO_LATE;

/** The time asked for. One that has passed is refused: "now" is asked for by giving none. */
export function plannedAt(v: unknown): Date | null {
  const at = parseWhen(v);
  if (at && Date.now() - +at > LEEWAY) throw new ValidationError(`${localStamp(at)} has passed: give a later time, or none to go live once it is approved`);
  return at;
}
/** Approved after its time it would go live at once, at a moment nobody chose. */
export function assertStillAhead(at: string | null | undefined) {
  if (at && Date.now() - +new Date(at) > LEEWAY) throw new ValidationError(`The planned time ${localStamp(new Date(at))} has passed: ask again with a new time`);
}

/**
 * May this plan be carried out now? What was approved is not asked again (order, test cases, Ready to go live), only what can have
 * changed since: the time is not long past, the stage is not frozen today, and the release was not rolled back in the stage before.
 * A newer release live there is no reason to stop: this one was approved for here.
 */
export async function assertPlanStands(r: { id: string; name: string; projectId: string }, unit: string, e: { name: string; slug: string }, at: string, user: AuthUser) {
  if (tooLate(at)) throw new ValidationError(`It could not go live within an hour of ${localStamp(new Date(at))}: ask again with a new time`);
  const path = await pathOf(r.projectId); const i = placeOf(path, e); if (i < 0) return;
  await assertStageOpen(r.projectId, path[i], user, new Date(), true);
  if (i === 0) return;
  const before = (await prisma.environment.findMany({ where: { projectId: r.projectId } })).find(x => placeOf(path, x) === i - 1);
  const last = ((before?.overrides as any)?.units?.[unit]?.history || []).filter((h: any) => h.releaseId === r.id || h.from === r.id).at(-1);
  if (last && last.releaseId !== r.id && /rollback/.test(String(last.why))) throw new ValidationError(`${r.name} was rolled back in ${before!.name} after this was planned`);
}

export type Waiting = { releaseId: string; at: string; canaryPercent?: number | null };
/** Something else goes live for the unit: the plan that waits goes with it, and says why. Returns that plan; null when there was none,
 *  when this is the plan itself, or when its release is the one that goes live. */
export function replacePlan(pin: any, by: { releaseId: string; what: string; own?: boolean; canary?: boolean }): Waiting | null {
  const was: Waiting | undefined = pin.scheduled; delete pin.scheduled; delete pin.missed;
  if (!was || by.own || (was.releaseId === by.releaseId && (!by.canary || was.canaryPercent))) return null;
  pin.missed = { releaseId: was.releaseId, at: was.at, message: `Replaced by ${by.what}` };
  return was;
}

/** What happened to a unit while nobody looked: a note for the people who may see the unit (its address names it: decision-monitor.ts,
 *  inbox), and the webhooks for monitoring.alert.
 *  It never throws: the switch, or what stopped it, stands whether or not it could be told. */
export async function tellOfUnit(e: { name: string; projectId: string }, unit: string, title: string, message: string, details: Record<string, any> = {}) {
  try {
    const p = await prisma.project.findUnique({ where: { id: e.projectId }, select: { workspaceId: true } }); if (!p) return;
    const href = `/p/${e.projectId}/units?unit=${encodeURIComponent(unit)}`; const alert = `${title}: ${unit.slice(unit.indexOf(':') + 1)} in ${e.name}`;
    await prisma.monitorNotification.create({ data: { workspaceId: p.workspaceId, title: alert, body: message, href } });
    const { dispatch } = await import('../services/webhooks.service.js');
    dispatch('monitoring.alert', { event: 'alert.firing', alert, metric: 'release_unit', message, details: { projectId: e.projectId, unit, environment: e.name, href, ...details } }, { workspaceId: p.workspaceId });
  } catch (err: any) { console.error('[units] not told', unit, err?.message || err); }
}
