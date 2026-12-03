// コマンドパレット（⌘P）: フローを開く・実行する、AI に頼む、パネルを切り替える。
import { useEffect, useMemo, useRef, useState } from 'react';
import { FileText, Globe, Pencil, Trash2, Play, ScanSearch, Settings, ShieldCheck, Sparkles, LayoutDashboard, PlayCircle } from 'lucide-react';
import { api } from '../lib/api';
import { deleteFlow, renameFlow, runFlow, setLanguage, startJob } from '../lib/actions';
import { useI18n } from '../lib/i18n';
import { getState, openTab, setState, useStore } from '../lib/store';

interface Cmd { id: string; label: string; hint?: string; icon: React.ReactNode; run: () => void }

export function CommandPalette() {
  const { lang, t } = useI18n();
  const open = useStore((s) => s.palette);
  const ws = useStore((s) => s.ws);
  const repo = useStore((s) => s.repo);
  const activeTab = useStore((s) => s.activeTab);
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setQ('');
      setSel(0);
      setTimeout(() => inputRef.current?.focus(), 0);
    }
  }, [open]);

  const cmds: Cmd[] = useMemo(() => {
    const out: Cmd[] = [];
    if (repo && ws) {
      const flowId = activeTab?.startsWith('flow:') ? activeTab.slice(5) : null;
      for (const f of ws.flows) {
        out.push({ id: `open:${f.id}`, label: f.flow?.title ?? f.id, hint: f.id, icon: <FileText size={14} className="text-steel" />, run: () => openTab('flow', f.id, f.flow?.title ?? f.id) });
      }
      if (flowId) {
        out.push({ id: 'run', label: t('palette.runFlow'), hint: '⌘↵', icon: <Play size={14} className="text-pass" />, run: () => runFlow(flowId) });
        out.push({ id: 'strict', label: t('palette.runStrict'), hint: t('palette.noModel'), icon: <ShieldCheck size={14} className="text-steel" />, run: () => runFlow(flowId, { strict: true }) });
        out.push({ id: 'review', label: t('palette.reviewFlow'), icon: <ShieldCheck size={14} className="text-orchid" />, run: () => startJob(api.review({ repo, id: flowId, text: getState().drafts[flowId] ?? ws.flows.find((f) => f.id === flowId)?.text ?? '' })) });
        out.push({ id: 'edit', label: t('palette.editFlow'), hint: '⌘K', icon: <Sparkles size={14} className="text-ember" />, run: () => setState({ inlineEdit: true }) });
        out.push({ id: 'rename', label: t('palette.renameFlow'), icon: <Pencil size={14} />, run: () => renameFlow(flowId) });
        out.push({ id: 'delete', label: t('palette.deleteFlow'), icon: <Trash2 size={14} className="text-fail" />, run: () => deleteFlow(flowId) });
      }
      out.push({ id: 'gen', label: t('palette.newFlowAi'), icon: <Sparkles size={14} className="text-ember" />, run: () => setState({ aiPanel: true }) });
      out.push({ id: 'all', label: t('palette.runAll'), icon: <PlayCircle size={14} />, run: () => startJob(api.runBatch(repo, []), false).then(() => setState({ bottom: true })) });
      out.push({ id: 'analyze', label: t('palette.reanalyze'), icon: <ScanSearch size={14} />, run: () => startJob(api.analyze(repo)) });
      out.push({ id: 'overview', label: t('palette.openOverview'), icon: <LayoutDashboard size={14} />, run: () => openTab('overview', repo, t('tab.overview')) });
      out.push({ id: 'settings', label: t('palette.openSettings'), icon: <Settings size={14} />, run: () => openTab('settings', repo, t('tab.settings')) });
    }
    out.push({
      id: 'lang-toggle',
      label: lang === 'ja' ? t('palette.switchLangEn') : t('palette.switchLangJa'),
      hint: lang === 'ja' ? 'EN' : 'JA',
      icon: <Globe size={14} className="text-steel" />,
      run: () => setLanguage(lang === 'ja' ? 'en' : 'ja', true),
    });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repo, ws, activeTab, lang]);

  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return cmds;
    return cmds.filter((c) => `${c.label} ${c.hint ?? ''}`.toLowerCase().includes(s));
  }, [cmds, q]);

  if (!open) return null;
  const close = () => setState({ palette: false });
  const exec = (c?: Cmd) => {
    if (!c) return;
    close();
    c.run();
  };
  return (
    <div className="fixed inset-0 z-50 flex justify-center bg-ink-0/60 pt-[12vh]" onClick={close}>
      <div className="h-fit w-full max-w-xl overflow-hidden rounded-xl border border-line-strong bg-ink-2 shadow-2xl shadow-black/50" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={t('palette.aria')}>
        <input ref={inputRef} value={q} onChange={(e) => { setQ(e.target.value); setSel(0); }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') close();
            if (e.key === 'ArrowDown') { e.preventDefault(); setSel((x) => Math.min(filtered.length - 1, x + 1)); }
            if (e.key === 'ArrowUp') { e.preventDefault(); setSel((x) => Math.max(0, x - 1)); }
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) exec(filtered[sel]);
          }}
          placeholder={t('palette.placeholder')} className="w-full border-b border-line bg-transparent px-4 py-3 text-[14px] outline-none placeholder:text-mute" />
        <ul className="max-h-[50vh] overflow-auto p-1">
          {filtered.length === 0 && <li className="px-3 py-2 text-[12.5px] text-mute">{t('common.notFound')}</li>}
          {filtered.map((c, i) => (
            <li key={c.id}>
              <button type="button" onMouseEnter={() => setSel(i)} onClick={() => exec(c)}
                className={`flex w-full items-center gap-2.5 rounded-md px-3 py-1.5 text-left text-[13px] ${i === sel ? 'bg-ink-3' : ''}`}>
                {c.icon}<span className="min-w-0 flex-1 truncate">{c.label}</span>
                {c.hint && <span className="shrink-0 font-mono text-[11px] text-mute">{c.hint}</span>}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
