// AI の提案を差分で確かめてから適用するモーダル。
import { useEffect, useMemo, useState } from 'react';
import { Check, FilePlus2, GitCompare, X } from 'lucide-react';
import { applyDiff } from '../lib/actions';
import { useI18n } from '../lib/i18n';
import { setState, useStore } from '../lib/store';
import { diffStats, lineDiff } from '../lib/diff';
import { Button, Kbd } from './ui';

export function DiffModal() {
  const { t } = useI18n();
  const diff = useStore((s) => s.diff);
  const [busy, setBusy] = useState(false);
  const lines = useMemo(() => (diff ? lineDiff(diff.before, diff.after) : []), [diff]);
  const stats = diffStats(lines);
  const otherFiles = diff?.plan?.changes.filter((c) => !c.rel_path.endsWith(`/${diff.flowId}.yaml`)) ?? [];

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

  if (!diff) return null;
  const accept = async () => {
    setBusy(true);
    await applyDiff();
    setBusy(false);
  };
  const isNew = diff.before === '';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink-0/80 p-6" role="dialog" aria-modal="true" aria-label={diff.title}>
      <div className="flex max-h-full w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-line-strong bg-ink-1 shadow-2xl shadow-black/50">
        <div className="flex items-start gap-3 border-b border-line px-4 py-3">
          {isNew ? <FilePlus2 size={18} className="mt-0.5 text-pass" /> : <GitCompare size={18} className="mt-0.5 text-steel" />}
          <div className="min-w-0 flex-1">
            <div className="text-[14px] font-semibold">{diff.title}</div>
            {diff.summary && <p className="mt-0.5 text-[12.5px] text-fg-2">{diff.summary}</p>}
          </div>
          <span className="shrink-0 font-mono text-[12px]"><span className="text-pass">+{stats.add}</span> <span className="text-fail">−{stats.del}</span></span>
          <button type="button" onClick={() => setState({ diff: null })} aria-label={t('common.close')} className="text-mute hover:text-fg"><X size={16} /></button>
        </div>
        {(diff.notes?.length ?? 0) > 0 && (
          <ul className="space-y-0.5 border-b border-line bg-ink-2/50 px-4 py-2 text-[12px] text-fg-2">
            {diff.notes!.map((n, i) => <li key={i}>{n}</li>)}
          </ul>
        )}
        <div className="min-h-0 flex-1 overflow-auto bg-ink-0 py-2 font-mono text-[12.5px] leading-[1.6]">
          {lines.map((l, i) => (
            <div key={i} className={`flex ${l.kind === 'add' ? 'bg-[#123524]' : l.kind === 'del' ? 'bg-[#3a1820]' : ''}`}>
              <span className="w-10 shrink-0 pr-2 text-right text-[11px] text-[#4d5a77] select-none">{l.a ?? ''}</span>
              <span className="w-10 shrink-0 pr-2 text-right text-[11px] text-[#4d5a77] select-none">{l.b ?? ''}</span>
              <span className={`w-4 shrink-0 select-none ${l.kind === 'add' ? 'text-pass' : l.kind === 'del' ? 'text-fail' : 'text-transparent'}`}>{l.kind === 'add' ? '+' : l.kind === 'del' ? '−' : ' '}</span>
              <span className={`pr-4 whitespace-pre-wrap ${l.kind === 'del' ? 'text-[#ffb3b3]' : l.kind === 'add' ? 'text-[#b6f2cf]' : 'text-fg-2'}`}>{l.text || ' '}</span>
            </div>
          ))}
        </div>
        <div className="flex items-center gap-3 border-t border-line px-4 py-3">
          <div className="min-w-0 flex-1 text-[11.5px] text-mute">
            {otherFiles.length > 0 ? t('diff.otherFiles', { files: otherFiles.map((f) => f.rel_path).join(', ') }) : ''}
            {t('diff.snapshotNote')}
          </div>
          <Button variant="ghost" onClick={() => setState({ diff: null })}>{t('common.discard')} <Kbd>Esc</Kbd></Button>
          <Button variant="primary" icon={<Check size={14} />} onClick={accept} disabled={busy}>{t('common.apply')} <Kbd>⌘↵</Kbd></Button>
        </div>
      </div>
    </div>
  );
}
