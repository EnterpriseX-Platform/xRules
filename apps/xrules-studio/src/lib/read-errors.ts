// Which failed reads a page has to say. Without this a page whose data did not come looks like one that has none.
export interface ReadError { message: string; status?: number; code?: string; /** the page is about this data: said also when only the right is missing */ page?: boolean }

/** The browser says this when no answer came at all; each browser in its own words. */
const NO_ANSWER = /^(failed to fetch|load failed|networkerror|network request failed)/i;
/** A page with less text than this shows nothing: only its frame, or a blank. */
const BLANK = 40;

/** One sentence each; not what the page already says, and not a missing right the page can do without. */
export function toSay(errors: ReadError[], pageText: string): string[] {
  const blank = pageText.trim().length < BLANK;
  const said = errors.filter(e => e.code !== 'ACCOUNT_CHANGED' && (e.status !== 403 || blank || e.page)).map(e => (!e.message || NO_ANSWER.test(e.message) ? 'The server did not answer' : /^not found\.?$/i.test(e.message) ? 'This page does not exist, or you cannot open it' : e.message));
  return Array.from(new Set(said)).filter(m => !pageText.includes(m));
}
