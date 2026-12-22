// The buttons the command palette presses on the open page, by their label.
export const RUN = /^(Run tests|Run all|Run cases|Run again)$/;
export const SUBMIT = /^(Submit for (approval|validation|review)|Review and submit)$/;
/** The labels are in lib/approvals.ts (approveLabel). Looked for in the page head only: a list may have an Approve on every row. */
export const APPROVE = /^(Sign off|Approve\b.*)$/;
