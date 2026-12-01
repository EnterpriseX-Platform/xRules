// Context carried between screens so nobody retypes it: the product (topic) last opened per project, and the last
// case. URL parameters (?topic=, ?case=) win; this fills the gap when you arrive from the menu.
const get = (k: string) => { try { return localStorage.getItem(k) || ''; } catch { return ''; } };
const set = (k: string, v: string) => { try { if (v) localStorage.setItem(k, v); } catch {} };
export const rememberTopic = (projectId: string, topicId?: string | null) => topicId && set(`xr-last-topic:${projectId}`, topicId);
export const lastTopic = (projectId: string) => get(`xr-last-topic:${projectId}`);
export const rememberCase = (projectId: string, caseId?: string | null) => caseId && set(`xr-last-case:${projectId}`, caseId);
export const lastCase = (projectId: string) => get(`xr-last-case:${projectId}`);
export const rememberVersion = (itemId: string, v?: string | number | null) => v !== undefined && v !== null && set(`xr-last-version:${itemId}`, String(v));
export const lastVersion = (itemId: string) => get(`xr-last-version:${itemId}`);
