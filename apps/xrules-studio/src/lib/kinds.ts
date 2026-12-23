// One name for each kind of decision, used on every screen.
export const KIND_NAME: Record<string, string> = {
  DECISION_TABLE: 'Decision table', DECISION_TREE: 'Decision tree', FORMULA: 'Calculation', SCORECARD: 'Scorecard',
  SCRIPT: 'Script', LOOKUP: 'Lookup', MODEL_CALL: 'Model call', AI_AGENT: 'AI agent', FLOW: 'Strategy', RULE_FLOW: 'Rule flow', NEXT_BEST_OFFER: 'Next best offer',
};
export const kindName = (t?: string) => KIND_NAME[String(t || '').toUpperCase()] || String(t || '').replace(/_/g, ' ').toLowerCase().replace(/^./, c => c.toUpperCase());
const STATUS_WORDS = new Set(['draft', 'testing', 'ready', 'published', 'archived', 'pending', 'approved', 'rejected', 'returned', 'withdrawn', 'live', 'paused', 'failed', 'success', 'error', 'running', 'done', 'active', 'inactive']);
/** A value of a list's column as people read it: stored codes (DECISION_TABLE, draft) in words; names and tags as they were typed. */
export const valueWord = (v: string) => KIND_NAME[v] || (STATUS_WORDS.has(v.toLowerCase()) || /^[A-Z]+(_[A-Z]+)+$/.test(v) ? kindName(v) : v);
