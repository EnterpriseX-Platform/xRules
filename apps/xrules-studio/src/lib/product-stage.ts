// Where a product is on its way to live, in four words, and what callers get of it. Read from the product's journey
// (backend platform/journey.ts), so the list, the head of the product and its Go live tab say the same.
import type { Journey } from '@/components/topic/TopicJourney';

export const STAGES = [{ word: 'Draft', step: 'rules' }, { word: 'Test', step: 'cases' }, { word: 'Approval', step: 'approval' }, { word: 'Live', step: 'golive' }] as const;
export type StageWord = typeof STAGES[number]['word'];
/** The stage the product stands at. Approved and not live yet: Live is the one it waits for. */
export const stageOf = (key: string): StageWord => (key === 'draft' ? 'Draft' : key === 'testing' ? 'Test' : key === 'review' ? 'Approval' : 'Live');

/** What callers get now, in one line. */
export function liveNote(j: Pick<Journey, 'state' | 'served'>): string {
  const s = j.served; if (!s) return '';
  const r = s.release && `release ${s.release.name}`; const where = s.environment ? ` in ${s.environment}` : '';
  // each installation answers for one environment: said where the product is live in another one than this server's
  const here = s.environment && j.state.environment && s.environment !== j.state.environment ? `, and this server answers for ${s.environment}` : where;
  if (j.state.key === 'live') return r ? `R${r.slice(1)}${here}` : 'Callers get each approval at once';
  if (!j.state.live) return r && (j.state.key === 'approved' || j.state.key === 'released') ? `Not in ${r}, which is live${where}` : '';
  return !r ? 'Callers get the last approved version' : `Callers${where} get ${r}${j.state.key === 'approved' || j.state.key === 'released' ? ', made before the last approval' : ''}`;
}

/** The tab a product opens on: Rules for who writes them, else what the person's team decides. */
export function startStep(may: (area: any, act: any) => boolean): 'rules' | 'cases' | 'approval' | 'golive' {
  if (may('products', 'edit')) return 'rules';
  if (may('products', 'approve')) return 'approval';
  if (may('products', 'validate') || may('models', 'validate')) return 'cases';
  return may('release', 'release') ? 'golive' : 'rules';
}

type Tone = 'pass' | 'attn' | 'draft';
export const stageTone = (key: string): Tone => (key === 'live' ? 'pass' : key === 'draft' ? 'draft' : 'attn');
/** The state in the list of products. Without the journey (an older server) only what the row itself holds is said. */
export function listStage(row: { inReview?: number; live?: number; decisions?: number; tests?: { run?: number } }, j?: { state: { key: string; label: string; live?: boolean } }): { tone: Tone; words: string } {
  if (j) return { tone: stageTone(j.state.key), words: `${j.state.label}${j.state.live && ['draft', 'testing', 'review'].includes(j.state.key) ? ', an earlier version is live' : ''}` };
  const key = row.inReview ? 'review' : row.live && row.live === row.decisions ? 'approved' : row.tests?.run ? 'testing' : 'draft';
  return { tone: key === 'approved' ? 'pass' : stageTone(key), words: { review: 'In review', approved: 'Approved', testing: 'Testing', draft: 'Draft' }[key] };
}
