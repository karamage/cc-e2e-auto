// コマンドパレット（⌘P）: カテゴリ分類・ファジー検索・フロー/実行履歴/レイアウト操作。
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity, Columns2, Copy, Database, FileCode2, FileText, Globe, Keyboard, LayoutDashboard, PanelBottom, PanelLeft,
  PanelRight, Pencil, Play, PlayCircle, ScanSearch, Settings, ShieldCheck, Sparkles, Trash2, WrapText,
} from 'lucide-react';
import { api } from '../lib/api';
import { deleteFlow, duplicateFlow, openInlineEdit, renameFlow, runFlow, setLanguage, startJob } from '../lib/actions';
import { useI18n } from '../lib/i18n';
import { getState, openTab, setState, useStore } from '../lib/store';
import { STATUS_COLOR, fmtAgo } from '../lib/steps';

interface Cmd {
  id: string;
  category: string;
  label: string;
  hint?: string;
  icon: React.ReactNode;
  run: () => void;
}

function matchScore(hay: string, query: string): number {
  const h = hay.toLowerCase();
  const q = query.trim().toLowerCase();
  if (!q) return 1;
  if (h.includes(q)) return 100 - h.indexOf(q);
  // トークン一致
  const parts = q.split(/\s+/);
  if (parts.every((p) => h.includes(p))) return 50;
  // サブシーケンス一致
  let hi = 0;
  for (let qi = 0; qi < q.length; qi++) {
    const idx = h.indexOf(q[qi], hi);
    if (idx < 0) return 0;
    hi = idx + 1;
  }
  return 10;
}

export function CommandPalette() {
  const { lang, t } = useI18n();
  const open = useStore((s) => s.palette);
  const ws = useStore((s) => s.ws);
  const repo = useStore((s) => s.repo);
  const runs = useStore((s) => s.runs);
  const activeTab = useStore((s) => s.activeTab);
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setQ('');
    setSel(0);
    setTimeout(() => inputRef.current?.focus(), 0);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setState({ palette: false });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  const cmds: Cmd[] = useMemo(() => {
    const out: Cmd[] = [];
    if (repo && ws) {
      const flowId = activeTab?.startsWith('flow:') ? activeTab.slice(5) : null;
      if (flowId) {
        const cat = t('palette.cat.flowActions');
        out.push({ id: 'run', category: cat, label: t('palette.runFlow'), hint: '⌘↵', icon: <Play size={14} className="text-pass" />, run: () => runFlow(flowId) });
        out.push({ id: 'strict', category: cat, label: t('palette.runStrict'), hint: '⌘⇧↵', icon: <ShieldCheck size={14} className="text-steel" />, run: () => runFlow(flowId, { strict: true }) });
        out.push({ id: 'edit', category: cat, label: t('palette.editFlow'), hint: '⌘K', icon: <Sparkles size={14} className="text-ember" />, run: () => openInlineEdit() });
        out.push({ id: 'review', category: cat, label: t('palette.reviewFlow'), icon: <ShieldCheck size={14} className="text-orchid" />, run: () => startJob(api.review({ repo, id: flowId, text: getState().drafts[flowId] ?? ws.flows.find((f) => f.id === flowId)?.text ?? '' })) });
        out.push({ id: 'cache', category: cat, label: t('palette.inspectCache'), icon: <Database size={14} className="text-tide" />, run: () => setState({ cacheModalFlowId: flowId }) });
        out.push({ id: 'export', category: cat, label: t('palette.exportFlow'), icon: <FileCode2 size={14} className="text-steel" />, run: () => setState({ exportModalFlowId: flowId }) });
        out.push({ id: 'dup', category: cat, label: t('palette.duplicateFlow'), icon: <Copy size={14} />, run: () => duplicateFlow(flowId) });
        out.push({ id: 'rename', category: cat, label: t('palette.renameFlow'), icon: <Pencil size={14} />, run: () => renameFlow(flowId) });
        out.push({ id: 'delete', category: cat, label: t('palette.deleteFlow'), icon: <Trash2 size={14} className="text-fail" />, run: () => deleteFlow(flowId) });
      }
      const flowCat = t('palette.cat.flows');
      for (const f of ws.flows) {
        out.push({ id: `open:${f.id}`, category: flowCat, label: f.flow?.title ?? f.id, hint: f.id, icon: <FileText size={14} className="text-steel" />, run: () => openTab('flow', f.id, f.flow?.title ?? f.id) });
      }
      const wsCat = t('palette.cat.actions');
      out.push({ id: 'gen', category: wsCat, label: t('palette.newFlowAi'), icon: <Sparkles size={14} className="text-ember" />, run: () => setState({ aiPanel: true }) });
      out.push({ id: 'all', category: wsCat, label: t('palette.runAll'), icon: <PlayCircle size={14} />, run: () => startJob(api.runBatch(repo, []), false).then(() => setState({ bottom: true })) });
      out.push({ id: 'all-strict', category: wsCat, label: t('palette.runAllStrict'), icon: <ShieldCheck size={14} className="text-steel" />, run: () => startJob(api.runBatch(repo, [], true), false).then(() => setState({ bottom: true })) });
      out.push({ id: 'analyze', category: wsCat, label: t('palette.reanalyze'), icon: <ScanSearch size={14} />, run: () => startJob(api.analyze(repo)) });
      out.push({ id: 'overview', category: wsCat, label: t('palette.openOverview'), icon: <LayoutDashboard size={14} />, run: () => openTab('overview', repo, t('tab.overview')) });
      out.push({ id: 'settings', category: wsCat, label: t('palette.openSettings'), icon: <Settings size={14} />, run: () => openTab('settings', repo, t('tab.settings')) });

      const runCat = t('palette.cat.runs');
      for (const r of runs.slice(0, 6)) {
        out.push({
          id: `run:${r.id}`,
          category: runCat,
          label: `${r.flow_title} (${r.passed}/${r.total})`,
          hint: fmtAgo(r.started_at),
          icon: <Activity size={14} style={{ color: STATUS_COLOR[r.status] }} />,
          run: () => openTab('run', r.id, t('tab.run', { id: r.flow_id })),
        });
      }
    }

    const viewCat = t('palette.cat.view');
    out.push({ id: 'rail', category: viewCat, label: t('palette.toggleRail'), hint: '⌘\\', icon: <Columns2 size={14} />, run: () => setState((s) => ({ stepRailOpen: !s.stepRailOpen })) });
    out.push({ id: 'wrap', category: viewCat, label: t('palette.toggleWrap'), hint: '⌥Z', icon: <WrapText size={14} />, run: () => setState((s) => ({ wordWrap: !s.wordWrap })) });
    out.push({ id: 'sidebar', category: viewCat, label: t('palette.toggleSidebar'), hint: '⌘B', icon: <PanelLeft size={14} />, run: () => setState((s) => ({ sidebar: !s.sidebar })) });
    out.push({ id: 'aiPanel', category: viewCat, label: t('palette.toggleAiPanel'), hint: '⌘L', icon: <PanelRight size={14} />, run: () => setState((s) => ({ aiPanel: !s.aiPanel })) });
    out.push({ id: 'bottom', category: viewCat, label: t('palette.toggleBottom'), hint: '⌘J', icon: <PanelBottom size={14} />, run: () => setState((s) => ({ bottom: !s.bottom })) });
    out.push({ id: 'shortcuts', category: viewCat, label: t('palette.shortcuts'), hint: '?', icon: <Keyboard size={14} />, run: () => setState({ shortcutsOpen: true }) });
    out.push({
      id: 'lang-toggle',
      category: viewCat,
      label: lang === 'ja' ? t('palette.switchLangEn') : t('palette.switchLangJa'),
      hint: lang === 'ja' ? 'EN' : 'JA',
      icon: <Globe size={14} className="text-steel" />,
      run: () => setLanguage(lang === 'ja' ? 'en' : 'ja', true),
    });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repo, ws, activeTab, lang, runs]);

  const filtered = useMemo(() => {
    if (!q.trim()) return cmds;
    return cmds
      .map((c) => ({ c, score: matchScore(`${c.label} ${c.hint ?? ''} ${c.category}`, q) }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .map((x) => x.c);
  }, [cmds, q]);

  if (!open) return null;
  const close = () => setState({ palette: false });
  const exec = (c?: Cmd) => {
    if (!c) return;
    close();
    c.run();
  };

  let lastCat = '';
  return (
    <div className="fixed inset-0 z-50 flex justify-center bg-ink-0/65 pt-[11vh]" onClick={close}>
      <div className="h-fit w-full max-w-xl overflow-hidden rounded-xl border border-line-strong bg-ink-2 shadow-2xl shadow-black/50" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={t('palette.aria')}>
        <input ref={inputRef} value={q} onChange={(e) => { setQ(e.target.value); setSel(0); }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') close();
            if (e.key === 'ArrowDown') { e.preventDefault(); setSel((x) => Math.min(filtered.length - 1, x + 1)); }
            if (e.key === 'ArrowUp') { e.preventDefault(); setSel((x) => Math.max(0, x - 1)); }
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) exec(filtered[sel]);
          }}
          placeholder={t('palette.placeholder')} className="w-full border-b border-line bg-transparent px-4 py-3 text-[14px] outline-none placeholder:text-mute" />
        <ul className="max-h-[54vh] overflow-auto p-1.5">
          {filtered.length === 0 && <li className="px-3 py-3 text-[12.5px] text-mute">{t('common.notFound')}</li>}
          {filtered.map((c, i) => {
            const showCat = !q.trim() && c.category !== lastCat;
            lastCat = c.category;
            return (
              <li key={c.id}>
                {showCat && <div className="mt-1.5 mb-0.5 px-2.5 text-[10.5px] font-semibold tracking-wider text-mute uppercase first:mt-0.5">{c.category}</div>}
                <button type="button" onMouseEnter={() => setSel(i)} onClick={() => exec(c)}
                  className={`flex w-full items-center gap-2.5 rounded-md px-3 py-1.5 text-left text-[13px] ${i === sel ? 'bg-ink-3 text-fg' : 'text-fg-2'}`}>
                  {c.icon}<span className="min-w-0 flex-1 truncate">{c.label}</span>
                  {q.trim() && <span className="shrink-0 text-[10.5px] text-mute">{c.category}</span>}
                  {c.hint && <span className="shrink-0 font-mono text-[11px] text-mute">{c.hint}</span>}
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
