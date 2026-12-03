// AI の提案を差分で確かめてから適用するモーダル（統合 / 左右分割切替・複数ファイルタブ対応）。
import { useEffect, useMemo, useState } from 'react';
import { Check, Columns2, FilePlus2, GitCompare, Rows3, X } from 'lucide-react';
import { applyDiff } from '../lib/actions';
import { useI18n } from '../lib/i18n';
import { setState, useStore } from '../lib/store';
import { diffStats, lineDiff, type DiffLine } from '../lib/diff';
import { Button, Kbd } from './ui';

interface SplitRow {
  left: DiffLine | null;
  right: DiffLine | null;
}

function toSplitRows(lines: DiffLine[]): SplitRow[] {
  const rows: SplitRow[] = [];
  let i = 0;
  while (i < lines.length) {
    if (lines[i].kind === 'same') {
      rows.push({ left: lines[i], right: lines[i] });
      i++;
      continue;
    }
    const dels: DiffLine[] = [];
    const adds: DiffLine[] = [];
    while (i < lines.length && lines[i].kind === 'del') dels.push(lines[i++]);
    while (i < lines.length && lines[i].kind === 'add') adds.push(lines[i++]);
    const n = Math.max(dels.length, adds.length);
    for (let k = 0; k < n; k++) {
      rows.push({ left: dels[k] ?? null, right: adds[k] ?? null });
    }
  }
  return rows;
}

export function DiffModal() {
  const { t } = useI18n();
  const diff = useStore((s) => s.diff);
  const [busy, setBusy] = useState(false);
  const [viewMode, setViewMode] = useState<'split' | 'unified'>('split');
  const [fileIdx, setFileIdx] = useState(0);

  const files = useMemo(() => {
    if (!diff) return [];
    if (diff.plan && diff.plan.changes.length > 0) {
      return diff.plan.changes.map((c) => ({
        path: c.rel_path,
        before: c.before ?? '',
        after: c.after ?? '',
      }));
    }
    return [{ path: `.cc-e2e/flows/${diff.flowId}.yaml`, before: diff.before, after: diff.after }];
  }, [diff]);

  useEffect(() => {
    setFileIdx(0);
  }, [diff]);

  const activeFile = files[fileIdx] ?? files[0];
  const lines = useMemo(() => (activeFile ? lineDiff(activeFile.before, activeFile.after) : []), [activeFile]);
  const splitRows = useMemo(() => (viewMode === 'split' ? toSplitRows(lines) : []), [lines, viewMode]);
  const stats = diffStats(lines);

  useEffect(() => {
    if (!diff) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setState({ diff: null });
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) accept();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [diff]);

  if (!diff || !activeFile) return null;
  const accept = async () => {
    setBusy(true);
    await applyDiff();
    setBusy(false);
  };
  const isNew = activeFile.before === '';
  const effectiveMode = isNew ? 'unified' : viewMode;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink-0/80 p-5" role="dialog" aria-modal="true" aria-label={diff.title}>
      <div className="flex max-h-full w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-line-strong bg-ink-1 shadow-2xl shadow-black/50">
        <div className="flex items-start gap-3 border-b border-line px-4 py-3">
          {isNew ? <FilePlus2 size={18} className="mt-0.5 shrink-0 text-pass" /> : <GitCompare size={18} className="mt-0.5 shrink-0 text-steel" />}
          <div className="min-w-0 flex-1">
            <div className="text-[14px] font-semibold">{diff.title}</div>
            {diff.summary && <p className="mt-0.5 text-[12.5px] text-fg-2">{diff.summary}</p>}
          </div>
          {!isNew && (
            <div className="flex shrink-0 items-center rounded-md border border-line bg-ink-0 p-0.5 text-[11px]">
              <button type="button" onClick={() => setViewMode('split')}
                className={`inline-flex items-center gap-1 rounded px-2 py-0.5 ${viewMode === 'split' ? 'bg-ink-3 text-fg' : 'text-mute hover:text-fg-2'}`}>
                <Columns2 size={11} />{t('diff.split')}
              </button>
              <button type="button" onClick={() => setViewMode('unified')}
                className={`inline-flex items-center gap-1 rounded px-2 py-0.5 ${viewMode === 'unified' ? 'bg-ink-3 text-fg' : 'text-mute hover:text-fg-2'}`}>
                <Rows3 size={11} />{t('diff.unified')}
              </button>
            </div>
          )}
          <span className="shrink-0 font-mono text-[12px]"><span className="text-pass">+{stats.add}</span> <span className="text-fail">−{stats.del}</span></span>
          <button type="button" onClick={() => setState({ diff: null })} aria-label={t('common.close')} className="text-mute hover:text-fg"><X size={16} /></button>
        </div>

        {/* 複数ファイルのタブ */}
        {files.length > 1 && (
          <div className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-line bg-ink-1 px-3 py-1">
            {files.map((f, idx) => (
              <button key={f.path} type="button" onClick={() => setFileIdx(idx)}
                className={`rounded px-2 py-0.5 font-mono text-[11.5px] ${idx === fileIdx ? 'bg-ink-3 text-fg' : 'text-mute hover:text-fg-2'}`}>
                {f.path}
              </button>
            ))}
          </div>
        )}

        {(diff.notes?.length ?? 0) > 0 && (
          <ul className="space-y-0.5 border-b border-line bg-ink-2/50 px-4 py-2 text-[12px] text-fg-2">
            {diff.notes!.map((n, i) => <li key={i}>{n}</li>)}
          </ul>
        )}

        <div className="min-h-0 flex-1 overflow-auto bg-ink-0 py-2 font-mono text-[12px] leading-[1.6]">
          {effectiveMode === 'unified' ? (
            lines.map((l, i) => (
              <div key={i} className={`flex ${l.kind === 'add' ? 'bg-[#123524]' : l.kind === 'del' ? 'bg-[#3a1820]' : ''}`}>
                <span className="w-10 shrink-0 pr-2 text-right text-[11px] text-[#4d5a77] select-none">{l.a ?? ''}</span>
                <span className="w-10 shrink-0 pr-2 text-right text-[11px] text-[#4d5a77] select-none">{l.b ?? ''}</span>
                <span className={`w-4 shrink-0 select-none ${l.kind === 'add' ? 'text-pass' : l.kind === 'del' ? 'text-fail' : 'text-transparent'}`}>{l.kind === 'add' ? '+' : l.kind === 'del' ? '−' : ' '}</span>
                <span className={`min-w-0 flex-1 pr-4 whitespace-pre-wrap break-all ${l.kind === 'del' ? 'text-[#ffb3b3]' : l.kind === 'add' ? 'text-[#b6f2cf]' : 'text-fg-2'}`}>{l.text || ' '}</span>
              </div>
            ))
          ) : (
            <div className="min-w-[680px]">
              <div className="sticky top-0 z-10 grid grid-cols-2 border-b border-line bg-ink-1/95 text-[11px] font-sans text-mute backdrop-blur-sm">
                <div className="border-r border-line/60 px-3 py-1">{t('diff.before')} · <span className="font-mono text-fg-2">{activeFile.path}</span></div>
                <div className="px-3 py-1">{t('diff.after')} · <span className="font-mono text-fg-2">{activeFile.path}</span></div>
              </div>
              {splitRows.map((row, i) => (
                <div key={i} className="grid grid-cols-2 border-b border-ink-1/40">
                  <div className={`flex border-r border-line/60 ${row.left?.kind === 'del' ? 'bg-[#3a1820]' : !row.left ? 'bg-ink-1/30' : ''}`}>
                    <span className="w-9 shrink-0 pr-2 text-right text-[10.5px] text-[#4d5a77] select-none">{row.left?.a ?? ''}</span>
                    <span className={`w-3.5 shrink-0 select-none ${row.left?.kind === 'del' ? 'text-fail' : 'text-transparent'}`}>{row.left?.kind === 'del' ? '−' : ' '}</span>
                    <span className={`min-w-0 flex-1 pr-3 whitespace-pre-wrap break-all ${row.left?.kind === 'del' ? 'text-[#ffb3b3]' : 'text-fg-2'}`}>{row.left?.text ?? ''}</span>
                  </div>
                  <div className={`flex ${row.right?.kind === 'add' ? 'bg-[#123524]' : !row.right ? 'bg-ink-1/30' : ''}`}>
                    <span className="w-9 shrink-0 pr-2 text-right text-[10.5px] text-[#4d5a77] select-none">{row.right?.b ?? ''}</span>
                    <span className={`w-3.5 shrink-0 select-none ${row.right?.kind === 'add' ? 'text-pass' : 'text-transparent'}`}>{row.right?.kind === 'add' ? '+' : ' '}</span>
                    <span className={`min-w-0 flex-1 pr-3 whitespace-pre-wrap break-all ${row.right?.kind === 'add' ? 'text-[#b6f2cf]' : 'text-fg-2'}`}>{row.right?.text ?? ''}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="flex items-center gap-3 border-t border-line px-4 py-3">
          <div className="min-w-0 flex-1 text-[11.5px] text-mute">
            {t('diff.snapshotNote')}
          </div>
          <Button variant="ghost" onClick={() => setState({ diff: null })}>{t('common.discard')} <Kbd>Esc</Kbd></Button>
          <Button variant="primary" icon={<Check size={14} />} onClick={accept} disabled={busy}>{t('common.apply')} <Kbd>⌘↵</Kbd></Button>
        </div>
      </div>
    </div>
  );
}
