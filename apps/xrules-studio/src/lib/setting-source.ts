// Where the value of a setting came from: an approved live change, a release, or somebody who typed it in. Read from what
// the server keeps; when the last change on record is not the value that is there, nothing is said.
export type Source = { kind: 'approval' | 'release' | 'typed'; at: string; by?: string | null; approvedBy?: string | null; requestId?: string; release?: string | null; environment?: string | null };
type Past = { action: string; at: string; by?: string | null; settingId?: string | null; details?: any };

const same = (a: any, b: any) => String(a ?? '').trim() === String(b ?? '').trim();
export function settingSource(row: { id: string; name: string; values?: Record<string, any> }, product: string, from: { requests?: any[]; history?: Past[] }): Source | null {
  const now = row.values?.[product]; if (now === undefined || now === null || now === '') return null;
  const found: { s: Source; /** undefined: a release is not known to hold another value */ to?: any }[] = [];
  for (const r of from.requests || []) {
    const c = r.status === 'APPROVED' && r.snapshot?.applied && (r.snapshot.changes || []).find((x: any) => x.settingId === row.id && x.product === product);
    if (c) found.push({ to: c.to, s: { kind: 'approval', at: r.snapshot.appliedAt, by: r.submittedBy, approvedBy: r.reviewedBy, requestId: r.id } });
  }
  for (const h of from.history || []) { const d = h.details || {};
    if (h.action === 'bundle.import') {
      const kept = (d.keptLive || []).some((k: any) => k.name === row.name && k.product === product);
      if ((d.items || []).some((i: string) => i.toLowerCase() === `productsettings:${row.name.toLowerCase()}`) && !kept && (!d.product || d.product === product)) found.push({ s: { kind: 'release', at: h.at, by: h.by, release: d.release ?? null, environment: d.environment ?? null } });
    } else if (h.settingId === row.id) {
      const c = (d.changes || []).find((x: any) => x.product === product); const to = c ? c.to : h.action === 'setting.create' ? d.values?.[product] : undefined;
      if (to !== undefined && to !== null) found.push({ to, s: { kind: 'typed', at: h.at, by: h.by } });
    }
  }
  const last = found.sort((a, b) => +new Date(b.s.at) - +new Date(a.s.at))[0];
  return last && (last.to === undefined || same(last.to, now)) ? last.s : null;
}
/** "Release 2026.3", "Approved by Bo", "Typed by Ann": the short line under the value. */
export const sourceText = (s: Source) => s.kind === 'approval' ? `Approved by ${s.approvedBy || 'an approver'}` : s.kind === 'release' ? (s.release ? `Release ${s.release}` : `Imported from ${s.environment || 'a file'}`) : `Typed by ${s.by || 'a member'}`;
