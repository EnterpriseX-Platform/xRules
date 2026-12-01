'use client';
// A square tick box drawn as a button (role=checkbox), used where the system needs a checkbox.
export function Tick({ checked, onChange, disabled, label }: { checked: boolean; onChange: () => void; disabled?: boolean; label: string }) {
  return (
    <button type="button" role="checkbox" aria-checked={checked} aria-label={label} title={label} disabled={disabled} onClick={onChange}
      className="h-8 w-8 inline-flex items-center justify-center hover:bg-[#e8e8e8] disabled:hover:bg-transparent disabled:opacity-50">
      <span className={`h-4 w-4 flex items-center justify-center border ${checked ? 'bg-[#161616] border-[#161616]' : 'border-[#161616] bg-white'}`}>
        {checked && <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="#fff" strokeWidth="1.8"><path d="M2.5 6.2l2.3 2.3 4.7-5" /></svg>}
      </span>
    </button>
  );
}
