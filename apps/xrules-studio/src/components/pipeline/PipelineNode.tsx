'use client';
// A step on the flow canvas in the Robot Factory (RunLoop) look: a 76 px square card with a coloured accent bar on
// the left and a tinted icon tile, the title and the kind under it in mono, square ports left (in) and right (out).
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { metaFor, STEP_BY_KIND } from './registry';

const MONO = "'IBM Plex Mono', ui-monospace, SFMono-Regular, Menlo, monospace";
const SIZE = 76;

// accent colour per kind (RunLoop's palette)
const ACCENT: Record<string, string> = {
  input: '#10B981', apiInput: '#10B981', apiinput: '#10B981', trigger: '#10B981',
  output: '#6366F1', findings: '#6366F1', apiResponse: '#6366F1', apiresponse: '#6366F1', end: '#6366F1',
  topicCall: '#7C3AED', topiccall: '#7C3AED', decisionEngine: '#2563EB', decisionengine: '#2563EB', condition: '#EC4899', routeProduct: '#D946EF',
  ruleCall: '#3B82F6', rulecall: '#3B82F6', callDecisionFlow: '#7C3AED', calldecisionflow: '#7C3AED', http: '#3B82F6',
  lookup: '#06B6D4', enrich: '#06B6D4', source: '#06B6D4', join: '#0891B2', write: '#15803D', items: '#0EA5E9',
  map: '#14B8A6', transform: '#14B8A6', assign: '#14B8A6', filter: '#EC4899', screen: '#EC4899', branch: '#EC4899',
  parallel: '#D946EF', fanout: '#D946EF', merge: '#0891B2', quality: '#F59E0B', filecheck: '#F59E0B', notify: '#F59E0B',
  score: '#6366F1', rank: '#6366F1', pick: '#22C55E', decisionLog: '#78716C', validate: '#F59E0B',
};
export const accentFor = (kind?: string) => ACCENT[kind || ''] || '#64748B';

const port = (side: 'left' | 'right'): React.CSSProperties => ({
  width: 8, height: 8, borderRadius: 1, [side]: -4, background: '#FCFCFA', border: '1px solid #8A867E',
});

export function PipelineNode({ type, data, selected }: NodeProps) {
  const d: any = data || {};
  const m = metaFor(type);
  const Icon = m.icon;
  const accent = accentFor(type);
  const sub = d.subtitle ?? m.sub?.(d);
  const status = d.__status === 'error' ? '#EF4444' : d.__status === 'ok' ? '#10B981' : null;
  const first = /^(input|apiInput|apiinput|trigger)$/.test(String(type));
  return (
    <div className="relative" style={{ width: SIZE }} title={d.label || m.title}>
      <div className="relative flex items-center justify-center transition-all duration-150"
        style={{ width: SIZE, height: SIZE, borderRadius: 2, background: '#FFFFFF',
          border: `1px solid ${selected ? accent : '#E7E5DE'}`,
          boxShadow: selected ? `0 0 0 3px color-mix(in srgb, ${accent} 18%, transparent)` : 'none' }}>
        <span aria-hidden style={{ position: 'absolute', left: 0, top: 4, bottom: 4, width: 2, background: accent, opacity: selected ? 1 : .55 }} />
        <span className="flex items-center justify-center" style={{ width: 40, height: 40, borderRadius: 2,
          background: `color-mix(in srgb, ${accent} 16%, transparent)`, border: `1px solid color-mix(in srgb, ${accent} 40%, transparent)` }}>
          <Icon style={{ color: accent, width: 20, height: 20 }} strokeWidth={1.75} />
        </span>
        {status && <span className="absolute" style={{ top: -4, right: -4, width: 10, height: 10, borderRadius: 2, background: status, boxShadow: `0 0 0 3px color-mix(in srgb, ${status} 20%, transparent)` }} />}
        {!first && <Handle type="target" position={Position.Left} id="l" style={port('left')} />}
        {type === 'condition' ? (
          // one out port per branch, in order, then Otherwise
          [...(d.branches || []), { id: 'else', label: 'Otherwise' }].map((b: any, i: number, all: any[]) => (
            <Handle key={b.id} type="source" position={Position.Right} id={String(b.id)} title={b.label || b.condition}
              style={{ ...port('right'), top: `${((i + 1) / (all.length + 1)) * 100}%`, ...(b.id === 'else' ? { background: '#E7E5DE' } : {}) }} />
          ))
        ) : type === 'branch' ? (
          <>
            <Handle type="source" position={Position.Right} id="true" style={{ ...port('right'), top: '33%' }} />
            <Handle type="source" position={Position.Right} id="false" style={{ ...port('right'), top: '67%' }} />
          </>
        ) : !m.end && <Handle type="source" position={Position.Right} id="r" style={port('right')} />}
      </div>
      <div className="absolute left-1/2 -translate-x-1/2 text-center pointer-events-none"
        style={{ top: SIZE + 6, width: 160, fontFamily: MONO, lineHeight: 1.3 }}>
        <div className="truncate" style={{ fontSize: 11.5, fontWeight: 500, color: '#171614' }}>{d.label || m.title}</div>
        <div className="truncate" style={{ fontSize: 9.5, letterSpacing: '.06em', color: '#8A867E', marginTop: 2 }}>{m.label}</div>
        {d.__out ? <div className="truncate tabular-nums" style={{ fontSize: 10, color: '#10B981', marginTop: 1 }}>{d.__out}</div>
          : sub && <div className="truncate" style={{ fontSize: 10, color: '#5E5B54', marginTop: 1 }}>{sub}</div>}
      </div>
    </div>
  );
}

// every known step kind (plus legacy kinds) renders with the same card
const LEGACY = ['assign', 'switch', 'declare', 'globals', 'foreach', 'sticky', 'end', 'dynamicRule', 'aiAgent', 'append', 'collect', 'debug', 'customCode', 'dbQuery', 'dbQuerySingle', 'rulecall', 'fanout', 'topiccall'];
export const pipelineNodeTypes: Record<string, typeof PipelineNode> = Object.fromEntries([...Object.keys(STEP_BY_KIND), ...LEGACY].map(k => [k, PipelineNode]));
