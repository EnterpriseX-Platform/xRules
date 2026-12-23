'use client';
// AI Assistant — floating bottom-right dock. Toggle with the message button or '?'/'a' shortcut.
// Calls POST /assistant/chat with the current project context.
import { useOneOpen } from '@/lib/one-open';
import { useState, useRef, useEffect, KeyboardEvent } from 'react';
import { usePathname } from 'next/navigation';
import { MessageSquare, Send, X, Bot, User } from 'lucide-react';
import { useMutation } from '@tanstack/react-query';
import { useProject } from '@/lib/store';
import { api } from '@/lib/api';
import { cn } from '@/lib/cn';
import { useAiModel, NoAiModel } from '@/lib/ai';

interface Msg {
  role: 'user' | 'assistant';
  content: string;
  ts: number;
  trace?: Array<{ tool: string; input: any; output: any }>;
}

export function AssistantPanel() {
  const pathname = usePathname() || '';
  const onCanvas = /\/(flows|data-flows|triggers|apis|jobs)\/[^/]+/.test(pathname);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [messages, setMessages] = useState<Msg[]>([]);
  const projectId = useProject((s) => s.currentProjectId);
  const topicId = (pathname.match(/\/topics\/([a-z0-9]{20,})/) || [])[1] || null;
  const scrollRef = useRef<HTMLDivElement>(null);
  useOneOpen('assistant', open, () => setOpen(false));

  // Global hotkey: cmd/ctrl + ; toggles panel
  useEffect(() => {
    const onKey = (e: any) => {
      if ((e.metaKey || e.ctrlKey) && e.key === ';') {
        e.preventDefault();
        setOpen(v => !v);
      }
    };
    const onToggle = () => setOpen(v => !v);
    window.addEventListener('keydown', onKey);
    const onClose = () => setOpen(false);
    window.addEventListener('xrules:toggle-assistant', onToggle);
    window.addEventListener('xrules:close-assistant', onClose);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('xrules:toggle-assistant', onToggle); window.removeEventListener('xrules:close-assistant', onClose); };
  }, []);

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [messages, open]);

  const mut = useMutation({
    mutationFn: async (next: Msg[]) => {
      const res = await api.post<{ reply: string; provider: string; model: string; trace?: any[] }>('/assistant/chat', {
        projectId, topicId,
        messages: next.map(m => ({ role: m.role, content: m.content })),
      });
      return res;
    },
    onSuccess: (res) => {
      setMessages(prev => [...prev, { role: 'assistant', content: res.reply, ts: Date.now(), trace: res.trace }]);
    },
    onError: (err: any) => {
      setMessages(prev => [...prev, {
        role: 'assistant',
        content: `Error: ${err.message || err}`,
        ts: Date.now(),
      }]);
    },
  });

  // topic tasks: the typed text is the case name or the policy sentence
  const TASKS: { id: 'explain_case' | 'draft_rule' | 'summarise_failures'; label: string; needsText: boolean }[] = [
    { id: 'explain_case', label: 'Explain case', needsText: true },
    { id: 'draft_rule', label: 'Draft rule from policy', needsText: true },
    { id: 'summarise_failures', label: 'Summarise failing tests', needsText: false },
  ];
  const taskMut = useMutation({
    mutationFn: (t: { id: string; text: string }) => api.post<{ reply: string }>('/assistant/task', { projectId, topicId, task: t.id, text: t.text }),
    onSuccess: (res) => setMessages(prev => [...prev, { role: 'assistant', content: res.reply, ts: Date.now() }]),
    onError: (err: any) => setMessages(prev => [...prev, { role: 'assistant', content: `Error: ${err.message || err}`, ts: Date.now() }]),
  });
  function runTask(t: typeof TASKS[number]) {
    const text = draft.trim();
    if (!topicId || busy || (t.needsText && !text)) return;
    setMessages(prev => [...prev, { role: 'user', content: t.needsText ? `${t.label}: ${text}` : t.label, ts: Date.now() }]);
    setDraft('');
    taskMut.mutate({ id: t.id, text });
  }
  const ai = useAiModel();
  const off = ai.ready && !ai.connected;
  const busy = mut.isPending || taskMut.isPending || off;

  function send() {
    const text = draft.trim();
    if (!text || !projectId || busy) return;
    const next: Msg[] = [...messages, { role: 'user', content: text, ts: Date.now() }];
    setMessages(next);
    setDraft('');
    mut.mutate(next);
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      send();
    }
  }

  return (
    <>
      {open && (
        <div className="fixed top-14 right-4 z-40 w-[380px] max-w-[calc(100vw-32px)] max-h-[70vh] card flex flex-col border !border-[#e0e0e0] shadow-[0_2px_6px_rgba(0,0,0,.2)]">
          <div className="px-3 py-2 border-b border-border flex items-center gap-2">
            <MessageSquare className="h-3.5 w-3.5 text-accent" />
            <span className="label-section">xRules Assistant</span>
            {!projectId && <span className="text-[12px] text-[#525252] ml-auto">Open a project to ask about it</span>}
          </div>

          <div ref={scrollRef} className={`flex-1 overflow-y-auto p-3 space-y-3 ${off && messages.length <= 1 ? '' : 'min-h-[260px]'}`}>
            {messages.map((m, i) => (
              <Bubble key={i} m={m} />
            ))}
            {(mut.isPending || taskMut.isPending) && (
              <div className="flex items-start gap-2">
                <div className="h-6 w-6 rounded-full bg-accent/15 flex items-center justify-center text-accent flex-shrink-0">
                  <Bot className="h-3 w-3" />
                </div>
                <div className="text-xs text-subtle pt-1.5">Working…</div>
              </div>
            )}
          </div>

          <div className="border-t border-border p-2">
            {off && <div className="px-1 pb-1.5"><NoAiModel /></div>}
            {topicId && (
              <div className="flex flex-wrap gap-1 px-1 pb-1.5">
                {TASKS.map(t => (
                  <button key={t.id} className="btn-ghost text-[11px] border border-border disabled:opacity-50"
                    disabled={busy || (t.needsText && !draft.trim())}
                    title={t.needsText ? (t.id === 'explain_case' ? 'Type a case name, e.g. New12' : 'Type the policy sentence') : undefined}
                    onClick={() => runTask(t)}>{t.label}</button>
                ))}
              </div>
            )}
            <textarea
              className="w-full resize-none bg-transparent border-0 outline-none px-2 py-1.5 text-xs"
              rows={2}
              placeholder={!projectId ? 'Pick a project first' : topicId ? 'Ask, or type a case name / policy sentence' : 'Ask anything'}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={onKeyDown}
              disabled={!projectId || busy}
            />
            <div className="flex items-center justify-end px-1 pt-1">
              <button
                className="btn-primary text-xs disabled:opacity-50"
                disabled={!draft.trim() || !projectId || busy}
                onClick={send}
              >
                <Send className="h-3 w-3" /> Send
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

function Bubble({ m }: { m: Msg }) {
  const isUser = m.role === 'user';
  return (
    <div className={cn('flex items-start gap-2', isUser && 'flex-row-reverse')}>
      <div className={cn(
        'h-6 w-6 rounded-full flex items-center justify-center flex-shrink-0',
        isUser ? 'bg-muted text-text' : 'bg-accent/15 text-accent',
      )}>
        {isUser ? <User className="h-3 w-3" /> : <Bot className="h-3 w-3" />}
      </div>
      <div className="flex flex-col gap-1.5 max-w-[280px]">
        {m.trace && m.trace.length > 0 && (
          <div className="space-y-1">
            {m.trace.map((t, i) => (
              <div key={i} className="rounded border border-border/70 bg-muted/30 px-2 py-1 text-[10px] font-mono text-subtle">
                <span className="text-accent">{t.tool}</span>(<span className="text-text">{compactJson(t.input)}</span>)
              </div>
            ))}
          </div>
        )}
        <div className={cn(
          'rounded px-2.5 py-1.5 text-xs leading-relaxed whitespace-pre-wrap break-words',
          isUser ? 'bg-muted' : 'border border-border bg-surface',
        )}>
          {renderContent(m.content)}
        </div>
      </div>
    </div>
  );
}

function compactJson(v: any): string {
  try { const s = JSON.stringify(v); return s.length > 60 ? s.slice(0, 57) + '…' : s; } catch { return String(v); }
}

// Lightweight markdown: render fenced ```json as a code block, the rest as paragraphs.
function renderContent(text: string) {
  const parts = text.split(/```(\w+)?\n([\s\S]*?)```/g);
  const out: React.ReactNode[] = [];
  for (let i = 0; i < parts.length; ) {
    const seg = parts[i];
    // Pattern: text, lang, code, text, lang, code, ...
    if (i % 3 === 0) {
      if (seg) out.push(<span key={`t${i}`}>{seg}</span>);
      i++;
    } else {
      const lang = parts[i] || '';
      const code = parts[i + 1] || '';
      out.push(
        <pre key={`c${i}`} className="bg-bg border border-border rounded p-2 my-1 font-mono text-[10px] overflow-x-auto">
          {lang && <div className="text-[9px] text-subtle uppercase mb-1">{lang}</div>}
          {code}
        </pre>
      );
      i += 2;
    }
  }
  return out;
}
