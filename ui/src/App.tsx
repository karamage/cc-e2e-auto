// アプリ全体のレイアウト（リサイズ可能なペイン・ステータスバー）とグローバルショートカット。
import { useEffect, useState } from 'react';
import { boot, openInlineEdit, requestCloseTab, runFlow, saveFlow } from './lib/actions';
import { useI18n } from './lib/i18n';
import { getState, openTab, setState, useStore } from './lib/store';
import { ActivityBar, BottomPanel, Dialog, Landing, StatusBar, TabBar, TitleBar, Toasts } from './components/Chrome';
import { Sidebar } from './components/Sidebar';
import { AiPanel } from './components/AiPanel';
import { FlowEditor } from './components/FlowEditor';
import { RunView } from './components/RunView';
import { Overview } from './components/Overview';
import { Settings } from './components/Settings';
import { DiffModal } from './components/DiffModal';
import { CommandPalette } from './components/CommandPalette';
import { ShortcutsModal } from './components/ShortcutsModal';
import { CacheModal, ExportModal } from './components/FlowModals';
import { Spinner } from './components/ui';

function startDrag(onMove: (dx: number, dy: number) => void) {
  return (e: React.MouseEvent) => {
    e.preventDefault();
    const sx = e.clientX;
    const sy = e.clientY;
    document.body.style.userSelect = 'none';
    const move = (ev: MouseEvent) => onMove(ev.clientX - sx, ev.clientY - sy);
    const up = () => {
      document.body.style.userSelect = '';
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };
}

export function App() {
  const { t } = useI18n();
  const info = useStore((s) => s.info);
  const repo = useStore((s) => s.repo);
  const ws = useStore((s) => s.ws);
  const sidebar = useStore((s) => s.sidebar);
  const aiPanel = useStore((s) => s.aiPanel);
  const bottom = useStore((s) => s.bottom);
  const sidebarWidth = useStore((s) => s.sidebarWidth);
  const aiPanelWidth = useStore((s) => s.aiPanelWidth);
  const bottomHeight = useStore((s) => s.bottomHeight);
  const tabs = useStore((s) => s.tabs);
  const activeTab = useStore((s) => s.activeTab);
  const [bootError, setBootError] = useState<string | null>(null);

  useEffect(() => {
    boot().catch((e) => setBootError(String(e?.message ?? e)));
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = getState();
      if (s.dialog) return;
      const el = e.target instanceof Element ? e.target : null;
      const isInput = !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || (el as HTMLElement).isContentEditable || !!el.closest('.cm-editor'));

      // `?` でショートカット一覧（入力中は除く）
      if (e.key === '?' && !e.metaKey && !e.ctrlKey && !e.altKey && !isInput && !s.palette && !s.diff) {
        e.preventDefault();
        setState({ shortcutsOpen: !s.shortcutsOpen });
        return;
      }

      // ⌥Z で行の折り返し切替
      if (e.altKey && !e.metaKey && !e.ctrlKey && e.code === 'KeyZ') {
        e.preventDefault();
        setState({ wordWrap: !s.wordWrap });
        return;
      }

      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      const k = e.key.toLowerCase();

      if (k === 'p') { e.preventDefault(); setState({ palette: !s.palette }); }
      else if (k === 'b') { e.preventDefault(); setState({ sidebar: !s.sidebar }); }
      else if (k === 'j') { e.preventDefault(); setState({ bottom: !s.bottom }); }
      else if (k === 'l') { e.preventDefault(); setState({ aiPanel: !s.aiPanel }); }
      else if (e.key === '\\') { e.preventDefault(); setState({ stepRailOpen: !s.stepRailOpen }); }
      else if (k >= '1' && k <= '9' && !e.shiftKey && !e.altKey) {
        const idx = Number(k) - 1;
        if (s.tabs[idx]) {
          e.preventDefault();
          setState({ activeTab: s.tabs[idx].key });
        }
      }
      else if (s.activeTab?.startsWith('flow:') && !s.diff && !s.palette && (k === 'k' || k === 'enter' || k === 's')) {
        if (el?.closest('.cm-editor')) return;
        e.preventDefault();
        const id = s.activeTab.slice(5);
        if (k === 'k') openInlineEdit();
        else if (k === 'enter') runFlow(id, { strict: e.shiftKey });
        else saveFlow(id);
      }
      else if (k === 'w' && s.activeTab) { e.preventDefault(); requestCloseTab(s.activeTab); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // リポジトリを開いたら概要タブを用意する
  useEffect(() => {
    if (repo && ws && getState().tabs.length === 0) openTab('overview', repo, t('tab.overview'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repo, ws]);

  if (bootError) return <div className="flex h-full items-center justify-center p-8 text-fail">{t('app.serverError', { error: bootError })}</div>;
  if (!info) return <div className="flex h-full items-center justify-center"><Spinner className="text-mute" /></div>;

  const tab = tabs.find((x) => x.key === activeTab);
  return (
    <div className="flex h-full flex-col bg-ink-0 text-fg">
      <TitleBar />
      {!repo || !ws ? (
        <div className="min-h-0 flex-1">{repo ? <div className="flex h-full items-center justify-center"><Spinner className="text-mute" /></div> : <Landing />}</div>
      ) : (
        <>
          <div className="flex min-h-0 flex-1">
            <ActivityBar />
            {sidebar && (
              <>
                <div className="shrink-0" style={{ width: sidebarWidth }}><Sidebar /></div>
                <div
                  className="w-[3px] shrink-0 cursor-col-resize bg-line/80 transition-colors hover:bg-steel"
                  onMouseDown={startDrag((dx) => setState({ sidebarWidth: Math.min(460, Math.max(196, sidebarWidth + dx)) }))}
                />
              </>
            )}
            <main className="flex min-w-0 flex-1 flex-col">
              <TabBar />
              <div className="min-h-0 flex-1">
                {tab?.kind === 'flow' && <FlowEditor key={tab.id} flowId={tab.id} />}
                {tab?.kind === 'run' && <RunView key={tab.id} runId={tab.id} />}
                {tab?.kind === 'overview' && <Overview />}
                {tab?.kind === 'settings' && <Settings />}
                {!tab && <Overview />}
              </div>
              {bottom && (
                <>
                  <div
                    className="h-[3px] shrink-0 cursor-row-resize bg-line/80 transition-colors hover:bg-steel"
                    onMouseDown={startDrag((_, dy) => setState({ bottomHeight: Math.min(480, Math.max(130, bottomHeight - dy)) }))}
                  />
                  <div className="shrink-0" style={{ height: bottomHeight }}><BottomPanel /></div>
                </>
              )}
            </main>
            {aiPanel && (
              <>
                <div
                  className="w-[3px] shrink-0 cursor-col-resize bg-line/80 transition-colors hover:bg-steel"
                  onMouseDown={startDrag((dx) => setState({ aiPanelWidth: Math.min(540, Math.max(280, aiPanelWidth - dx)) }))}
                />
                <div className="shrink-0" style={{ width: aiPanelWidth }}><AiPanel /></div>
              </>
            )}
          </div>
          <StatusBar />
        </>
      )}
      <DiffModal />
      <CommandPalette />
      <ShortcutsModal />
      <CacheModal />
      <ExportModal />
      <Dialog />
      <Toasts />
    </div>
  );
}
