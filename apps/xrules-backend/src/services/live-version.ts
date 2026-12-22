// The approved versions of a rule. The API runs the highest PUBLISHED row of rule_versions, never the working copy,
// so everything that puts content live (publish, a promoted challenger, an approved split, an approved library item,
// an imported release) leaves such a row through writeLive(); a missing row would mean an approved change nobody gets.
import { prisma } from '../config/database.js';

const same = (a: any, b: any) => JSON.stringify(stable(a)) === JSON.stringify(stable(b));
// jsonb gives keys back in its own order: compare content, not key order
export const stable = (v: any): any => (Array.isArray(v) ? v.map(stable) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, stable(v[k])])) : v ?? null);

/** What a version holds, from a rule row or a version row. Nothing falls back to the working copy: what is empty was approved empty. */
const some = (v: any) => (v && typeof v === 'object' && !Object.keys(v).length ? null : v ?? null);
export const contentOf = (x: any) => ({ definition: x?.definition ?? {}, inputSchema: some(x?.inputSchema), outputSchema: some(x?.outputSchema), ruleVariables: some(x?.ruleVariables) });
export const sameContent = (a: any, b: any) => same(contentOf(a), contentOf(b));

/** The version the API runs: the highest one that was approved. */
export const liveVersionOf = (ruleId: string, db: any = prisma) => db.ruleVersion.findFirst({ where: { ruleId, status: 'PUBLISHED' }, orderBy: { version: 'desc' } });

/** The library reference a version was made from (mode, pin, version, difference): undefined = a version from before this was kept. */
export const refOfVersion = (v: any): any | null | undefined => (v?.changeStats && typeof v.changeStats === 'object' && 'libraryRef' in v.changeStats ? v.changeStats.libraryRef : undefined);
const bareRef = (ref: any) => { if (!ref || typeof ref !== 'object') return null; const { origins: _shown, ...rest } = ref; return rest; };

/** The reference of a live rule changed and its content did not (Own copy, a pin, moved to the library): its live version says so too. */
export async function keepRef(ruleId: string, userId: string) {
  const r: any = await prisma.rule.findUnique({ where: { id: ruleId } });
  if (r && r.status === 'PUBLISHED' && (await isLiveContent(r))) await writeLive(r, { message: 'Library reference', userId });
}

/** The working copy is exactly what was last approved. */
export async function isLiveContent(rule: any): Promise<boolean> {
  const v = await liveVersionOf(rule.id); return !!v && sameContent(v, rule);
}

/**
 * Leave an approved version holding this content and return its number.
 * definition omitted = the working copy goes live (the rule becomes PUBLISHED); given = that content goes live and the
 * working copy stays as it is (a draft on top keeps its lines and moves to the number after the new version), unless it
 * holds just that. libraryRef: the reference the given definition was made from (default: the one that is live).
 */
export async function writeLive(rule: any, o: { message: string; userId: string; definition?: any; libraryRef?: any }): Promise<number> {
  return prisma.$transaction(async tx => {
    const rows = await tx.ruleVersion.findMany({ where: { ruleId: rule.id }, orderBy: { version: 'desc' }, select: { id: true, version: true, status: true } });
    const max = rows[0]?.version ?? 0;
    const live = await liveVersionOf(rule.id, tx);
    const base = o.definition === undefined ? contentOf(rule) : { ...contentOf(live || rule), definition: o.definition };
    // nothing in the working copy is left waiting: it is what goes live
    const working = o.definition === undefined || sameContent(rule, base);
    const ref = bareRef(o.libraryRef !== undefined ? o.libraryRef : working ? rule.libraryRef : refOfVersion(live) ?? null);
    let version: number;
    if (live && sameContent(live, base)) {                                    // already live: publishing again changes nothing
      version = live.version;
      if (!same(refOfVersion(live), ref)) await tx.ruleVersion.update({ where: { id: live.id }, data: { changeStats: { ...((live.changeStats as any) || {}), libraryRef: ref } as any } });
    } else {
      version = working && rule.version > max ? rule.version : max + 1;       // a number is never used for two contents
      await tx.ruleVersion.create({ data: { ruleId: rule.id, version, status: 'PUBLISHED', message: o.message, createdById: o.userId, definition: base.definition as any, changeStats: { libraryRef: ref } as any,
        inputSchema: base.inputSchema ?? undefined, outputSchema: base.outputSchema ?? undefined, ruleVariables: base.ruleVariables ?? undefined } as any });
    }
    // content that arrives by itself (a library version) never brings an archived rule back: only publishing the rule does
    const back = o.definition === undefined || rule.status !== 'ARCHIVED';
    if (working) await tx.rule.update({ where: { id: rule.id }, data: { ...(back && { status: 'PUBLISHED' }), version } });
    else if (rule.status === 'PUBLISHED') { if (rule.version !== version) await tx.rule.update({ where: { id: rule.id }, data: { version } }); }
    else if (rule.version <= version) await tx.rule.update({ where: { id: rule.id }, data: { version: version + 1 } });
    return version;
  });
}
