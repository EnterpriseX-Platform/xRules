// What an entry of the change history says beside its label: the thing it was about, and what changed on it.
const isObj = (v: any): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
const scalar = (v: any) => v === null || v === undefined || typeof v !== 'object';
/** decisionDate → decision date */
export const words = (k: string) => String(k).replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').toLowerCase();
const some = (l: any[], n = 3) => (l.length > n ? `${l.slice(0, n).join(', ')} and ${l.length - n} more` : l.join(', '));
const say = (v: any): string => (v === null || v === undefined || v === '' ? 'none' : v === true ? 'on' : v === false ? 'off' : Array.isArray(v) && v.every(scalar) ? some(v) || 'none' : String(v));
const plain = (v: any) => scalar(v) || (Array.isArray(v) && v.every(scalar));

/** The name of the thing: what the entry keeps, else the name its id has now (`named`), else ''. */
export function thing(a: any, named: (id: string) => string | undefined = () => undefined): string {
  const d = a.details || {}, act = String(a.action || '');
  if (act === 'auth.act_as.start') return d.target || '';
  if (act === 'environment.pin') return d.release || '';
  if (act.startsWith('live_param.')) return some(Array.from(new Set((d.changes || []).map((c: any) => c.name).filter(Boolean))));
  if (act === 'tenant.ai_models.update') return some(Array.from(new Set((d.changes || []).map((c: any) => c.connection).filter(Boolean))));
  if (act.startsWith('member.') || act.startsWith('user.') || act.startsWith('operator.')) return d.email || d.name || '';
  const kept = d.name || d.email || (act.startsWith('gate.') && d.product) || d.release || d.environment;
  return (scalar(kept) && kept ? String(kept) : '') || (a.resourceId && named(String(a.resourceId))) || (typeof d.unit === 'string' ? d.unit.replace(':', ' ').replace(/_/g, ' ') : '') || (scalar(d.operation) && d.operation ? String(d.operation) : '');
}

/** What changed on it, in words; the opened entry has the rest (facts). */
export function detail(a: any): string {
  const d = a.details || {};
  return [base(a, d), d.testingMode ? 'Self-approved in testing mode' : ''].filter(Boolean).join(' · ');
}

const days = (n: any) => (n ? `${n} days` : 'keep all');
const records = (n: any) => `${Number(n || 0).toLocaleString('en-GB')} decision record${Number(n) === 1 ? '' : 's'}`;
/** One change of a list: the field or product it is about, from and to when they are short. */
const change = (c: any): string => {
  const on = c.field ? words(c.field) : c.product || c.name || (c.use ? words(c.use) : '') || c.connection || [c.team, c.area && words(c.area)].filter(Boolean).join(', ');
  if (c.action) return [on, c.action, c.fields?.length && c.action === 'edited' ? `(${some(c.fields.map(words))})` : ''].filter(Boolean).join(' ');
  return 'from' in c || 'to' in c ? (plain(c.from) && plain(c.to) ? `${on}: ${say(c.from)} to ${say(c.to)}` : `${on} changed`) : on;
};
function base(a: any, d: any): string {
  const act = String(a.action || '');
  if (act === 'auth.act_as.start') return d.teams?.length ? `in ${d.teams.join(', ')}` : '';
  if (act === 'release.promote') return `to ${d.to}`;
  if (act === 'environment.pin') return `${d.environment}${d.from ? `, was ${d.from}` : ''}`;
  if (act === 'environment.remove') return d.release ? `had ${d.release}` : '';
  if (act === 'env.values') return some(d.keys || []);
  if (act.startsWith('member.')) return [d.role, d.to?.role, d.to?.canApprove !== undefined ? `approver ${d.to.canApprove ? 'on' : 'off'}` : '', d.to?.canTune !== undefined ? `live settings ${d.to.canTune ? 'on' : 'off'}` : ''].filter(Boolean).join(' · ');
  if (act.startsWith('live_param.')) return (d.changes || []).map((c: any) => `${c.product}: ${c.from ?? 'none'} to ${c.to}`).join('; ');
  if (act === 'fixsession.summary') return `${d.summary?.changes?.length ?? 0} changes${d.ticket ? ` · ${d.ticket}` : ''} · owners told: ${(d.summary?.notify || []).join(', ')}`;
  if (act === 'access.update') return [...(d.added || []).map((t: string) => `new team ${t}`), ...(d.removed || []).map((t: string) => `team ${t} removed`), d.rights?.length && `rights of ${some(Array.from(new Set(d.rights.map((r: any) => r.team))))}`, d.members?.length && `people in ${some(Array.from(new Set(d.members.map((m: any) => m.team))))}`].filter(Boolean).join(' · ');
  if (act === 'api_key.delete') return [d.prefix, d.systemName].filter(Boolean).join(' · ');
  if (act.startsWith('tenant.safety.')) return `${d.before ? 'on' : 'off'} to ${d.after ? 'on' : 'off'}`;
  if (act === 'tenant.approval_days') return `${d.before ? `${d.before} days` : 'none'} to ${d.after ? `${d.after} days` : 'none'}`;
  if (act === 'tenant.time_zone') return `${d.before || 'none'} to ${d.after || 'none'}`;
  if (act === 'tenant.decisions_keep') return `${days(d.before)} to ${days(d.after)}`;
  if (act.startsWith('decisions.')) return [records(d.removed), d.before && `from before ${String(d.before).slice(0, 10)}`, d.automatic && 'automatic', d.heldBy?.length && `some kept for ${d.heldBy.length === 1 ? 'a simulation' : `${d.heldBy.length} simulations`}`].filter(Boolean).join(' · ');
  if (d.decisionsRemoved) return `${records(d.decisionsRemoved)} deleted with it`;
  if (act.startsWith('project.member.')) return [d.from, d.to].filter(Boolean).map((r: string) => r.toLowerCase()).join(' to ');
  if (act === 'product.assign') return `${d.from || 'no product'} to ${d.to || 'no product'}`;
  const fields = Array.isArray(d.changed) ? d.changed : isObj(d.changed) ? Object.keys(d.changed) : Array.isArray(d.fields) ? d.fields : [];
  const list = Array.isArray(d.changes) ? d.changes.map((c: any) => (isObj(c) ? change(c) : words(c))).filter(Boolean) : [];
  return [
    d.version !== undefined && scalar(d.version) && `version ${d.version}`,
    d.renamedFrom && `was ${d.renamedFrom}`,
    list.length ? some(list, 2) : fields.length ? some(fields.map((f: any) => words(String(f)))) : '',
    !list.length && 'from' in d && 'to' in d && plain(d.from) && plain(d.to) && `${say(d.from)} to ${say(d.to)}`,
    act.startsWith('unit.') && d.env,
    d.cases?.length && some(d.cases),
  ].filter(Boolean).join(' · ');
}

// said elsewhere in the panel, or only of use to the program
const LEFT_OUT = ['projectId', 'actAs', 'highlight', 'name', 'note', 'decisionNote', 'reason', 'comment', 'message'];
const tell = (v: any): string => (scalar(v) ? say(v) : Array.isArray(v) ? v.map(x => (isObj(x) && ('from' in x || 'to' in x || 'action' in x) ? (plain(x.from) && plain(x.to) ? change(x) : `${words(x.field || x.team || '')}: ${JSON.stringify(x.from ?? null)} to ${JSON.stringify(x.to ?? null)}`) : tell(x))).join('\n') || 'none'
  : 'from' in v || 'to' in v ? `${tell(v.from)} to ${tell(v.to)}` : Object.entries(v).map(([k, x]) => `${words(k)}: ${tell(x)}`).join(', ') || 'none');
/** Everything the entry keeps, for the opened entry: names first, ids last. */
export function facts(a: any): { label: string; value: string; id: boolean }[] {
  const all = Object.entries(a.details || {}).filter(([k, v]) => !LEFT_OUT.includes(k) && v !== undefined && v !== null && v !== '').map(([k, v]) => {
    const w = words(k); return { label: w.charAt(0).toUpperCase() + w.slice(1), value: tell(v), id: /(^|\s)ids?$/.test(w) || k === 'fixSession' || k === 'checksum' };
  });
  if (a.resourceId) all.push({ label: 'Id', value: String(a.resourceId), id: true });
  return [...all.filter(f => !f.id), ...all.filter(f => f.id)];
}
