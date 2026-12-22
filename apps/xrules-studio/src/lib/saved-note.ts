// What the server adds to the answer of a save: live products go on with the content they were approved with until they are approved again.
import type { QueryClient } from '@tanstack/react-query';
import { toastChanged } from './listRemove';

/** The sentence in the answer (`note`), or null when no live product is touched. */
export const noteOf = (answer: any): string | null => (typeof answer?.note === 'string' && answer.note.trim()) || null;

/** Call it once after a save of a reason, a list, a word or a setting: says the sentence, and the products read again what waits and on whom. */
export function afterSharedSave(qc: QueryClient, answer: any): void {
  const note = noteOf(answer); if (note) toastChanged(note);
  for (const k of ['topic', 'topic-ready', 'journey', 'reviews']) void qc.invalidateQueries({ queryKey: [k] });
}
