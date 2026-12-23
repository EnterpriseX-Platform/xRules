'use client';
// A one-line text box as tall as its text: a long formula or name wraps, so it can be read without scrolling inside the box.
// It never holds a line break: Enter stays with the caller, and breaks in pasted text become spaces.
import { forwardRef } from 'react';

type Props = Omit<React.TextareaHTMLAttributes<HTMLTextAreaElement>, 'onChange' | 'value'> & { value: string; onText: (text: string, el: HTMLTextAreaElement) => void; /** size of text, padding and lines: the same for the box and for the copy that gives it its height */ box?: string };

export const GrowBox = forwardRef<HTMLTextAreaElement, Props>(function GrowBox({ value, onText, box = 'min-h-10 px-2 py-2.5 text-[15px] leading-5', className = '', placeholder, ...rest }, ref) {
  return (
    <span className="relative block w-full min-w-0">
      <span aria-hidden data-grow className={`${box} invisible block whitespace-pre-wrap break-words`}>{`${value || placeholder || ''} `}</span>
      <textarea {...rest} ref={ref} rows={1} value={value} placeholder={placeholder} className={`${box} absolute inset-0 h-full w-full resize-none overflow-hidden break-words ${className}`}
        onChange={e => { const el = e.target; const at = el.selectionStart; const text = el.value.replace(/\r?\n/g, ' '); onText(text, el); if (text !== el.value) requestAnimationFrame(() => el.setSelectionRange(at, at)); }} />
    </span>
  );
});
