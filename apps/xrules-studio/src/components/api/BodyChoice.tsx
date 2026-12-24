'use client';
// Whether an API takes its body flat ("Applicant.Age") or nested. Part of the request schema, so it waits in the draft with it.
const BOTH = 'flat-or-nested';
export const takesBoth = (schema: any) => schema?.['x-body'] === BOTH;
export function withChoice(schema: any, both: boolean) { const { 'x-body': _was, ...rest } = schema || {}; return both ? { ...rest, 'x-body': BOTH } : rest; }

export function BodyChoice({ schema, onChange }: { schema: any; onChange: (schema: any) => void }) {
  return <label className="flex items-center gap-2 text-[14px]"><input type="checkbox" checked={takesBoth(schema)} onChange={e => onChange(withChoice(schema, e.target.checked))} /> The body may be flat or nested</label>;
}
