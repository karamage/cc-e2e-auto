// アプリ全体のレイアウトとグローバルショートカット。
import { useEffect, useState } from 'react';
import { boot, runFlow, saveFlow } from './lib/actions';
import { useI18n } from './lib/i18n';
import { closeTab, getState, openTab, setState, useStore } from './lib/store';
import { ActivityBar, BottomPanel, Dialog, Landing, TabBar, TitleBar, Toasts } from './components/Chrome';
import { Sidebar } from './components/Sidebar';
import { AiPanel } from './components/AiPanel';
import { FlowEditor } from './components/FlowEditor';
import { RunView } from './components/RunView';
import { Overview } from './components/Overview';
import { Settings } from './components/Settings';
import { DiffModal } from './components/DiffModal';
import { CommandPalette } from './components/CommandPalette';
import { Spinner } from './components/ui';

export function App() {
  const { t } = useI18n();
  const info = useStore((s) => s.info);
  const repo = useStore((s) => s.repo);
  const ws = useStore((s) => s.ws);
  const sidebar = useStore((s) => s.sidebar);
  const aiPanel = useStore((s) => s.aiPanel);
  const bottom = useStore((s) => s.bottom);
  const tabs = useStore((s) => s.tabs);
  const activeTab = useStore((s) => s.activeTab);
  const [bootError, setBootError] = useState<string | null>(null);

  useEffect(() => {
    boot().catch((e) => setBootError(String(e?.message ?? e)));
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod || getState().dialog) return;
      const k = e.key.toLowerCase();
      const s = getState();
      if (k === 'p') { e.preventDefault(); setState({ palette: !s.palette }); }
      else if (k === 'b') { e.preventDefault(); setState({ sidebar: !s.sidebar }); }
      else if (k === 'j') { e.preventDefault(); setState({ bottom: !s.bottom }); }
      else if (k === 'l') { e.preventDefault(); setState({ aiPanel: !s.aiPanel }); }
      else if (s.activeTab?.startsWith('flow:') && !s.diff && !s.palette && (k === 'k' || k === 'enter' || k === 's')) {
        // エディタにフォーカスが無くても、開いているフローに効かせる
        const target = e.target as HTMLElement | null;
        if (target?.closest('.cm-editor')) return;
        e.preventDefault();
        const id = s.activeTab.slice(5);
        if (k === 'k') setState({ inlineEdit: true });
        else if (k === 'enter') runFlow(id);
        else saveFlow(id);
      }
      else if (k === 'w' && s.activeTab) { e.preventDefault(); closeTab(s.activeTab); }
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

  const tab = tabs.find((t) => t.key === activeTab);
  return (
    <div className="flex h-full flex-col bg-ink-0 text-fg">
      <TitleBar />
      {!repo || !ws ? (
        <div className="min-h-0 flex-1">{repo ? <div className="flex h-full items-center justify-center"><Spinner className="text-mute" /></div> : <Landing />}</div>
      ) : (
        <div className="flex min-h-0 flex-1">
          <ActivityBar />
          {sidebar && <div className="w-72 shrink-0 border-r border-line"><Sidebar /></div>}
          <main className="flex min-w-0 flex-1 flex-col">
            <TabBar />
            <div className="min-h-0 flex-1">
              {tab?.kind === 'flow' && <FlowEditor key={tab.id} flowId={tab.id} />}
              {tab?.kind === 'run' && <RunView key={tab.id} runId={tab.id} />}
              {tab?.kind === 'overview' && <Overview />}
              {tab?.kind === 'settings' && <Settings />}
              {!tab && <Overview />}
            </div>
            {bottom && <div className="h-56 shrink-0"><BottomPanel /></div>}
          </main>
          {aiPanel && <div className="w-[360px] shrink-0 border-l border-line"><AiPanel /></div>}
        </div>
      )}
      <DiffModal />
      <CommandPalette />
      <Dialog />
      <Toasts />
    </div>
  );
}
