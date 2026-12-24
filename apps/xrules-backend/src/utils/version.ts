// Which program is running: the build says so in XRULES_VERSION (the tag of the image). A program that was not built that way
// says the version of its package with "-dev", so it is never taken for a released one. Not to be confused with XRULES_ENV,
// the environment it runs in.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** The words of a build as they are kept with a decision: one short word, or null when there are none. */
export const versionOf = (v: unknown): string | null => String(v ?? '').trim().replace(/\s+/g, '-').slice(0, 64) || null;
function packaged(): string {
  try { return `${JSON.parse(readFileSync(join(__dirname, '../../package.json'), 'utf8')).version}-dev`; } catch { return 'dev'; }
}
/** Read once: it cannot change while the program runs. */
export const PROGRAM_VERSION: string = versionOf(process.env.XRULES_VERSION) ?? packaged();
