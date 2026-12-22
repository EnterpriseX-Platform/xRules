// What the person who looks at a waiting version (a scorecard's, a snapshot's) can do with it now. The server decides who may
// approve; the page shows only the button that would work, and says why when the person has the right but not for this version.
export type Waiting = { status: string; by?: string | null; review?: { id: string; signedOffBy?: string | null; signedOffAt?: string | null } | null };
export type Gate = { canApprove: boolean; blocks: string[] };
export type Step = { act: 'signoff' | 'approve' | null; why: string };

const NONE: Step = { act: null, why: '' };
const say = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
export function versionStep(v: Waiting, p: { mayValidate: boolean; gate?: Gate | null; me?: string; everything?: boolean }): Step {
  if (!/^Waiting/.test(v.status)) return NONE;
  // no request: the organization works without teams or without approval, and Model Validation decides alone
  if (!v.review) return !p.mayValidate ? NONE : v.by && v.by === p.me && !p.everything ? { act: null, why: 'You made this version, so someone else approves it' } : { act: 'approve', why: '' };
  if (!p.gate) return NONE;
  const own = p.gate.blocks.find(b => /^you (requested|created|changed)/.test(b));
  if (!v.review.signedOffAt && p.gate.blocks.some(b => /signed off$/.test(b))) return !p.mayValidate ? NONE : own ? { act: null, why: say(own) } : { act: 'signoff', why: '' };
  if (p.gate.canApprove) return { act: 'approve', why: '' };
  return p.gate.blocks.some(b => /not an approver/.test(b)) ? NONE : { act: null, why: say(p.gate.blocks[0] || '') };
}
