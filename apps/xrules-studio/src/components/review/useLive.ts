'use client';
// The live version of a rule or a flow, for the "Live now" side of what changes.
import { useQuery } from '@tanstack/react-query';
import { api, rulesApi } from '@/lib/api';
import type { Content } from './changes';

export interface LiveOf { /** null: never live; undefined: not known */ live: Content | null | undefined; /** what is sent, when it holds more than the page already has */ now?: Content; version?: number }
/** The same version the API runs: the highest published one. */
export const newestLive = (versions: any[]): any | null => (versions || []).filter(v => String(v?.status).toUpperCase() === 'PUBLISHED').sort((a, b) => b.version - a.version)[0] || null;

async function load(kind: 'rule' | 'flow', id: string): Promise<LiveOf> {
  try {
    const v = newestLive(await api.get<any[]>(`/${kind === 'flow' ? 'flows' : 'rules'}/${id}/versions`)); if (!v) return { live: null };
    if (kind === 'flow') return { live: v.graph ? { graph: v.graph } : undefined, version: v.version };
    // variables and schemas go live with the rule: compared as soon as the version says them
    if (!('ruleVariables' in v)) return { live: { definition: v.definition }, version: v.version };
    const pick = (x: any): Content => ({ definition: x.definition, ruleVariables: x.ruleVariables ?? null, inputSchema: x.inputSchema ?? null, outputSchema: x.outputSchema ?? null });
    const r = await rulesApi.get(id); return { live: pick(v), ...('ruleVariables' in r && { now: pick(r) }), version: v.version };
  } catch { return { live: undefined }; }
}
/** stamp: anything that changes when the thing does, so its live version is asked again. */
export function useLive(items: { id: string; kind: 'rule' | 'flow'; stamp?: string }[], enabled = true) {
  const { data, isFetched } = useQuery({ queryKey: ['live-version', items.map(i => `${i.kind}:${i.id}:${i.stamp || ''}`).join()], enabled: enabled && items.length > 0,
    queryFn: async () => Object.fromEntries(await Promise.all(items.map(async i => [i.id, await load(i.kind, i.id)] as const))) as Record<string, LiveOf> });
  return { live: data, ready: !enabled || !items.length || isFetched };
}
