'use client';
import { Btn, Input, Modal, Notice, PageHead } from '@/components/pipeline/ui';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { EntityTable } from '@/components/EntityList';
import { datasetsApi, api } from '@/lib/api';
import { Select } from '@/components/ui/Select';
import { DropZone } from '@/components/pipeline/ui';
import { useListRemove } from '@/lib/listRemove';
import { useCan } from '@/lib/perms';
import { MoreOptions } from '@/components/pipeline/MoreOptions';
import { OverflowMenu } from '@/components/ui/frame';
import { timeAgo } from '@/lib/when-words';

const FORMAT: Record<string, string> = { jsonl: 'JSON lines', json: 'JSON', csv: 'CSV' };

export default function DatasetsPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const mayEdit = useCan({ projectId })('data');
  const qc = useQueryClient();
  const [showCreate, setShowCreate] = useState(false);

  const { data: rows = [], isLoading, error } = useQuery({
    queryKey: ['datasets', projectId],
    queryFn: () => datasetsApi.list(projectId),
  });

  const remove = useListRemove<any>({ queryKey: ['datasets', projectId], noun: 'file', name: r => `"${r.name}"`, remove: r => api.del(`/datasets/${r.id}`) });

  return (
    <div className="page-pad">
      <PageHead title="Case files" primary={mayEdit && <Btn onClick={() => setShowCreate(true)}>Upload file</Btn>} />
      {error && <div className="mb-4"><Notice kind="error">Couldn't load the files: {(error as Error).message}</Notice></div>}
      {(!error || rows.length > 0) && <EntityTable
        rows={rows}
        isLoading={isLoading}
        emptyText="No files yet"
        columns={[
          {
            header: 'File',
            cell: (d: any) => <div className="py-1"><div className="font-semibold break-words">{d.name}</div><div className="max-w-[420px] truncate text-[12px] text-[#525252]" title={d.uri || undefined}>{[FORMAT[String(d.format || '').toLowerCase()] || d.format, d.uri].filter(Boolean).join(' · ')}</div></div>,
          },
          { header: 'Rows', cell: (d: any) => <span className="tabular-nums">{Number(d.rowCount ?? 0).toLocaleString()}</span>, align: 'right' },
          { header: 'Uploaded', cell: (d: any) => timeAgo(d.createdAt) || '—' },
          {
            header: '', align: 'right',
            cell: (d: any) => mayEdit && <div onClick={e => e.stopPropagation()}><OverflowMenu small label={`More for ${d.name}`} items={[{ label: 'Remove', danger: true, disabled: remove.isBusy(d), onClick: () => remove.request(d) }]} /></div>,
          },
        ]}
      />}
      {showCreate && (
        <UploadDialog
          projectId={projectId}
          onClose={() => setShowCreate(false)}
          onCreated={() => qc.invalidateQueries({ queryKey: ['datasets', projectId] })}
        />
      )}
      {remove.confirm}
    </div>
  );
}

function UploadDialog({ projectId, onClose, onCreated }: { projectId: string; onClose: () => void; onCreated: () => void }) {
  const [name, setName] = useState('');
  const [format, setFormat] = useState<'jsonl' | 'csv' | 'json'>('jsonl');
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);

  const mut = useMutation({
    meta: { silent: true },
    mutationFn: () => {
      const inline = parseInline(text, format);
      if (!Array.isArray(inline)) throw new Error('Could not parse content as ' + format.toUpperCase());
      return datasetsApi.create({ projectId, name, format, inline });
    },
    onSuccess: () => { onCreated(); onClose(); },
    onError: (e: any) => setError(e.message),
  });

  async function onFile(f: File) {
    if (!f) return;
    if (!name) setName(f.name.replace(/\.[^.]+$/, ''));
    const ext = f.name.toLowerCase().split('.').pop();
    if (ext === 'csv') setFormat('csv');
    else if (ext === 'json') setFormat('json');
    else setFormat('jsonl');
    setText(await f.text());
  }

  const previewRows = (() => {
    try { return parseInline(text, format)?.length || 0; } catch { return 0; }
  })();

  return (
    <Modal title="Upload file" onClose={onClose} onSubmit={() => { mut.mutate(); }} submitLabel={mut.isPending ? 'Uploading' : previewRows ? `Upload ${previewRows.toLocaleString()} row${previewRows === 1 ? '' : 's'}` : 'Upload'} submitDisabled={mut.isPending || !previewRows || !name.trim()} error={error}>
          <DropZone accept=".jsonl,.json,.csv,.txt" onFile={onFile} label={previewRows ? `${previewRows.toLocaleString()} rows read · drop another file to replace` : 'Drop a CSV or JSON file here or click to choose'} />
          {!!text.trim() && !previewRows && <div className="text-[13px] text-[#a2191f]">No rows could be read as {FORMAT[format]}. Choose another format under More options.</div>}
          <Input id="cf-name" label="Name" value={name} onChange={setName} />
          <MoreOptions>
            <div>
              <label htmlFor="cf-format" className="block text-[12px] text-[#525252] mb-1.5">Format</label>
              <Select id="cf-format" className="input w-full" value={format} onChange={(e) => setFormat(e.target.value as any)}>
                <option value="jsonl">JSON lines (one object per line)</option>
                <option value="json">JSON (a list)</option>
                <option value="csv">CSV (names in the first row)</option>
              </Select>
            </div>
            <div>
              <label htmlFor="cf-text" className="block text-[12px] text-[#525252] mb-1.5">Content, to paste or correct</label>
              <textarea id="cf-text" className="input w-full h-56 py-2 font-mono text-[12px]" value={text} onChange={(e) => setText(e.target.value)}
                placeholder={format === 'jsonl' ? '{"customerTier":"platinum","orderAmount":1500}\n{"customerTier":"gold","orderAmount":600}' : format === 'json' ? '[{"customerTier":"platinum","orderAmount":1500}]' : 'customerTier,orderAmount\nplatinum,1500\ngold,600'} />
            </div>
          </MoreOptions>
    </Modal>
  );
}

// Parse JSONL / JSON / CSV text into an array of row objects.
// Returns null on unrecoverable parse error.
function parseInline(text: string, format: string): any[] | null {
  const t = text.trim();
  if (!t) return [];
  try {
    if (format === 'json') {
      const v = JSON.parse(t);
      return Array.isArray(v) ? v : [v];
    }
    if (format === 'jsonl') {
      return t.split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
    }
    if (format === 'csv') {
      const lines = t.split(/\r?\n/).filter(Boolean);
      if (!lines.length) return [];
      const header = parseCsvLine(lines[0]);
      return lines.slice(1).map((line) => {
        const cells = parseCsvLine(line);
        const obj: Record<string, any> = {};
        header.forEach((h, i) => {
          const v = cells[i];
          if (v === undefined) { obj[h] = null; return; }
          if (/^-?\d+(\.\d+)?$/.test(v)) obj[h] = Number(v);
          else if (v === 'true' || v === 'false') obj[h] = v === 'true';
          else obj[h] = v;
        });
        return obj;
      });
    }
  } catch {
    return null;
  }
  return null;
}

function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuote = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') {
      if (inQuote && line[i + 1] === '"') { cur += '"'; i++; }
      else inQuote = !inQuote;
    } else if (c === ',' && !inQuote) {
      out.push(cur); cur = '';
    } else {
      cur += c;
    }
  }
  out.push(cur);
  return out;
}
