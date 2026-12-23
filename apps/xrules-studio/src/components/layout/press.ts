// The buttons the command palette presses on the open page, by their label.
export const RUN = /^(Run tests|Run all( cases| checks)?|Run cases|Run again|Check what changed)$/;
export const SUBMIT = /^((Send|Submit) for (approval|validation|review)|Send version \d+ for approval|Review and (send|submit)|Ask to change)$/;
/** The labels are in lib/approvals.ts (approveLabel). Looked for in the page head only: a list may have an Approve on every row. */
export const APPROVE = /^(Sign off|Approve\b.*)$/;
