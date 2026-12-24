// The rules a webhook listens to, and who may change it: the same decision as the API (services/webhooks.service assertManage).
export interface HookRules { ruleIds?: string[] }
/** Administrators change every webhook. Anyone else: those whose rules are all in projects where they may edit integration. */
export const mayManageHook = (hook: HookRules, admin: boolean, mine: Set<string>): boolean => admin || (!!hook.ruleIds?.length && hook.ruleIds.every(id => mine.has(id)));
/** The rules to send. Saved with none, a webhook hears the whole organization, so "chosen rules" with none chosen is null: not to be saved. */
export const hookRuleIds = (all: boolean, picked: string[]): string[] | null => (all ? [] : picked.length ? picked : null);
/** How a delivery went, as a word and its tone. */
export const deliveryWord = (d: { status: string }): { word: string; tone: 'pass' | 'attn' | 'fail' } => (d.status === 'SENT' ? { word: 'Received', tone: 'pass' } : d.status === 'WAITING' ? { word: 'Will be tried again', tone: 'attn' } : { word: 'Not received', tone: 'fail' });
