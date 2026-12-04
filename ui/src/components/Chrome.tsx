// IDE の外枠: タイトルバー・アクティビティバー・タブ・下部パネル・ステータスバー・トースト・初回画面。
import { useEffect, useId, useRef, useState } from 'react';
import {
  Activity, AlertTriangle, Bot, Check, ChevronDown, CircleAlert, Command, FileCode2, FolderGit2, FolderOpen,
  GitBranch, Globe, Info, Keyboard, LayoutDashboard, ListChecks, PanelBottom, PanelLeft, PanelRight, Play, Plus,
  Radar, Server, Settings as SettingsIcon, Square, Trash2, WrapText, X, CheckCircle2, Columns2,
} from 'lucide-react';
import { api } from '../lib/api';
import { refreshRepoTelemetry, registerRepo, requestCloseTab, selectRepo, setLanguage } from '../lib/actions';
import { LANGUAGES, useI18n } from '../lib/i18n';
import { closeAllTabs, closeOtherTabs, dismissToast, openTab, setState, toast, useStore, type Activity as ActivityId } from '../lib/store';
import type { LangPref } from '../lib/types';
import { STATUS_COLOR } from '../lib/steps';
import { Button, IconButton, Kbd, Spinner } from './ui';
import { JobIcon } from './AiPanel';

export function TitleBar() {
  const { t } = useI18n();
  const info = useStore((s) => s.info);
  const repo = useStore((s) => s.repo);
  const ws = useStore((s) => s.ws);
  const sidebar = useStore((s) => s.sidebar);
  const aiPanel = useStore((s) => s.aiPanel);
  const bottom = useStore((s) => s.bottom);
  const [open, setOpen] = useState(false);
  return (
    <div className="flex h-10 shrink-0 items-center gap-2 border-b border-line bg-ink-1 pr-2 pl-3">
      <div className="flex items-center gap-2 pr-1">
        <Logo />
        <span className="text-[12.5px] font-semibold tracking-tight">CC E2E Studio</span>
      </div>
      <div className="relative">
        <button type="button" onClick={() => setOpen(!open)} className="flex h-7 items-center gap-1.5 rounded-md px-2 text-[12.5px] hover:bg-ink-3">
          <FolderGit2 size={14} className="text-steel" />
          <span className="max-w-[200px] truncate">{ws?.repo_name ?? t('chrome.selectRepo')}</span>
          <ChevronDown size={12} className="text-mute" />
        </button>
        {open && (
          <>
            <div className="fixed inset-0 z-30" onClick={() => setOpen(false)} />
            <div className="absolute top-8 left-0 z-40 w-96 rounded-lg border border-line-strong bg-ink-2 p-1 shadow-2xl shadow-black/40">
              {(info?.repos ?? []).map((r) => (
                <div key={r.path} className={`group flex items-center gap-2 rounded px-2 py-1.5 hover:bg-ink-3 ${r.path === repo ? 'bg-ink-3' : ''}`}>
                  <button type="button" className="min-w-0 flex-1 text-left" onClick={() => { setOpen(false); selectRepo(r.path); }}>
                    <div className="truncate text-[12.5px]">{r.name}</div>
                    <div className="truncate font-mono text-[10.5px] text-mute">{r.remote ?? r.path}</div>
                  </button>
                  <button type="button" title={t('chrome.unregisterRepo')} className="invisible text-mute group-hover:visible hover:text-fail"
                    onClick={async () => { await api.removeRepo(r.path); if (r.path === repo) setState({ repo: null, ws: null, tabs: [], activeTab: null }); }}>
                    <Trash2 size={12} />
                  </button>
                </div>
              ))}
              <div className="my-1 border-t border-line" />
              <button type="button" onClick={() => { setOpen(false); setState({ repo: null, ws: null, tabs: [], activeTab: null }); }} className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-[12.5px] hover:bg-ink-3">
                <Plus size={13} />{t('chrome.addRepo')}
              </button>
            </div>
          </>
        )}
      </div>
      {repo && <AppServerChip repo={repo} />}
      <div className="flex-1" />
      <button type="button" onClick={() => setState({ palette: true })} className="flex h-7 w-72 max-w-[34vw] items-center gap-2 rounded-md border border-line bg-ink-0 px-2.5 text-[12px] text-mute transition-colors hover:border-line-strong hover:text-fg-2">
        <Command size={12} /><span className="truncate">{t('chrome.searchPalette')}</span><span className="ml-auto shrink-0"><Kbd>⌘P</Kbd></span>
      </button>
      <div className="flex-1" />
      <LanguageSwitcher />
      <IconButton icon={<PanelLeft size={15} />} title={t('chrome.toggleSidebar')} active={sidebar} onClick={() => setState({ sidebar: !sidebar })} />
      <IconButton icon={<PanelBottom size={15} />} title={t('chrome.toggleBottom')} active={bottom} onClick={() => setState({ bottom: !bottom })} />
      <IconButton icon={<PanelRight size={15} />} title={t('chrome.toggleAiPanel')} active={aiPanel} onClick={() => setState({ aiPanel: !aiPanel })} />
    </div>
  );
}

function LanguageSwitcher() {
  const { lang, langPref, t } = useI18n();
  const [open, setOpen] = useState(false);
  const current = LANGUAGES.find((l) => l.code === lang);
  const choose = (pref: LangPref) => {
    setOpen(false);
    setLanguage(pref);
  };
  const option = (pref: LangPref, label: string) => (
    <button key={pref} type="button" onClick={() => choose(pref)}
      className="flex w-full items-center gap-2 rounded px-2 py-1 text-left text-[12px] hover:bg-ink-3">
      <span className="w-3.5 text-steel">{langPref === pref ? <Check size={12} /> : null}</span>
      <span className="flex-1">{label}</span>
    </button>
  );
  return (
    <div className="relative">
      <button type="button" onClick={() => setOpen(!open)} title={t('lang.title')} aria-label={t('lang.title')}
        className="flex h-7 items-center gap-1 rounded-md px-2 text-[11.5px] font-medium text-mute hover:bg-ink-3 hover:text-fg">
        <Globe size={13} />
        <span>{current?.short ?? lang.toUpperCase()}</span>
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-30" onClick={() => setOpen(false)} />
          <div className="absolute top-8 right-0 z-40 w-44 rounded-lg border border-line-strong bg-ink-2 p-1 shadow-2xl shadow-black/40">
            {option('auto', t('lang.auto'))}
            <div className="my-1 border-t border-line" />
            {LANGUAGES.map((l) => option(l.code, l.label))}
          </div>
        </>
      )}
    </div>
  );
}

function Logo({ size = 18, framed = false }: { size?: number; framed?: boolean }) {
  const uid = useId();
  const id = (name: string) => `${uid}-${name}`;
  if (framed) {
    const botD = 'M 12.29 22.22 L 20.49 14.02 A 1.00 1.00 0 0 1 21.91 14.02 L 23.18 15.29 A 1.00 1.00 0 0 1 23.18 16.71 L 14.98 24.91 A 1.00 1.00 0 0 1 13.56 24.91 L 12.29 23.64 A 1.00 1.00 0 0 1 12.29 22.22 Z';
    return (
      <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" className="shrink-0">
        <defs>
          <linearGradient id={id('bg')} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#17233d" />
            <stop offset="55%" stopColor="#0d1426" />
            <stop offset="100%" stopColor="#070b16" />
          </linearGradient>
          <linearGradient id={id('rim')} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#9cc9ff" stopOpacity="0.34" />
            <stop offset="100%" stopColor="#3b5a8a" stopOpacity="0.08" />
          </linearGradient>
          <linearGradient id={id('tide')} x1="0" y1="1" x2="1" y2="0">
            <stop offset="0%" stopColor="#15aea8" />
            <stop offset="100%" stopColor="#4eead8" />
          </linearGradient>
          <linearGradient id={id('steel')} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#96daff" />
            <stop offset="100%" stopColor="#3696fc" />
          </linearGradient>
          <linearGradient id={id('ember')} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#ffdc7a" />
            <stop offset="100%" stopColor="#f58a20" />
          </linearGradient>
          <clipPath id={id('bot')}>
            <path d={botD} />
          </clipPath>
        </defs>
        <rect x="1" y="1" width="30" height="30" rx="7.2" fill={`url(#${id('bg')})`} stroke={`url(#${id('rim')})`} strokeWidth="0.9" />
        <path d={botD} fill={`url(#${id('tide')})`} />
        <path clipPath={`url(#${id('bot')})`} d="M 14.98 7.94 L 23.18 16.14 A 1.00 1.00 0 0 1 23.18 17.56 L 21.91 18.83 A 1.00 1.00 0 0 1 20.49 18.83 L 12.29 10.63 A 1.00 1.00 0 0 1 12.29 9.21 L 13.56 7.94 A 1.00 1.00 0 0 1 14.98 7.94 Z" fill="#050a14" fillOpacity="0.42" />
        <path d="M 14.98 7.09 L 23.18 15.29 A 1.00 1.00 0 0 1 23.18 16.71 L 21.91 17.98 A 1.00 1.00 0 0 1 20.49 17.98 L 12.29 9.78 A 1.00 1.00 0 0 1 12.29 8.36 L 13.56 7.09 A 1.00 1.00 0 0 1 14.98 7.09 Z" fill={`url(#${id('steel')})`} />
        <path d="M 12.81 13.28 L 14.72 15.19 A 1.15 1.15 0 0 1 14.72 16.81 L 12.81 18.72 A 1.15 1.15 0 0 1 11.19 18.72 L 9.28 16.81 A 1.15 1.15 0 0 1 9.28 15.19 L 11.19 13.28 A 1.15 1.15 0 0 1 12.81 13.28 Z" fill={`url(#${id('ember')})`} />
      </svg>
    );
  }
  const botD = 'M 7.95 18.58 L 16.72 9.81 A 1.10 1.10 0 0 1 18.28 9.81 L 19.69 11.22 A 1.10 1.10 0 0 1 19.69 12.78 L 10.92 21.55 A 1.10 1.10 0 0 1 9.37 21.55 L 7.95 20.13 A 1.10 1.10 0 0 1 7.95 18.58 Z';
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" className="shrink-0">
      <defs>
        <linearGradient id={id('tide')} x1="0" y1="1" x2="1" y2="0">
          <stop offset="0%" stopColor="#16b2ac" />
          <stop offset="100%" stopColor="#4eead8" />
        </linearGradient>
        <linearGradient id={id('steel')} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#96daff" />
          <stop offset="100%" stopColor="#3696fc" />
        </linearGradient>
        <linearGradient id={id('ember')} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#ffdc7a" />
          <stop offset="100%" stopColor="#f58a20" />
        </linearGradient>
        <clipPath id={id('bot')}>
          <path d={botD} />
        </clipPath>
      </defs>
      <path d={botD} fill={`url(#${id('tide')})`} />
      <path clipPath={`url(#${id('bot')})`} d="M 10.92 3.30 L 19.69 12.07 A 1.10 1.10 0 0 1 19.69 13.63 L 18.28 15.04 A 1.10 1.10 0 0 1 16.72 15.04 L 7.95 6.27 A 1.10 1.10 0 0 1 7.95 4.72 L 9.37 3.30 A 1.10 1.10 0 0 1 10.92 3.30 Z" fill="#050a14" fillOpacity="0.42" />
      <path d="M 10.92 2.45 L 19.69 11.22 A 1.10 1.10 0 0 1 19.69 12.78 L 18.28 14.19 A 1.10 1.10 0 0 1 16.72 14.19 L 7.95 5.42 A 1.10 1.10 0 0 1 7.95 3.87 L 9.37 2.45 A 1.10 1.10 0 0 1 10.92 2.45 Z" fill={`url(#${id('steel')})`} />
      <path d="M 8.48 9.07 L 10.53 11.12 A 1.25 1.25 0 0 1 10.53 12.88 L 8.48 14.93 A 1.25 1.25 0 0 1 6.72 14.93 L 4.67 12.88 A 1.25 1.25 0 0 1 4.67 11.12 L 6.72 9.07 A 1.25 1.25 0 0 1 8.48 9.07 Z" fill={`url(#${id('ember')})`} />
    </svg>
  );
}

function AppServerChip({ repo }: { repo: string }) {
  const { t } = useI18n();
  const ws = useStore((s) => s.ws);
  const st = useStore((s) => s.appStatus);
  const jobsLen = useStore((s) => s.jobs.length);
  const [busy, setBusy] = useState(false);
  const refresh = () => api.appStatus(repo).then((appStatus) => setState({ appStatus })).catch(() => {});
  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, 6000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repo, jobsLen]);
  const external = ws?.config.base_url;
  if (external) {
    return <span className="flex items-center gap-1.5 rounded-md px-2 text-[11.5px] text-mute" title={t('chrome.externalUrlHint')}><Server size={12} className="text-steel" />{external}</span>;
  }
  const start = ws?.config.start ?? ws?.profile?.start;
  if (!start) return null;
  return (
    <div className="flex items-center gap-1.5 rounded-md border border-line bg-ink-0/60 px-2 py-0.5 text-[11.5px]">
      <span className={`h-1.5 w-1.5 rounded-full ${st?.running ? 'bg-pass shadow-[0_0_6px_var(--color-pass)]' : 'bg-mute'}`} />
      {st?.running ? (
        <>
          <a href={st.base_url ?? '#'} target="_blank" rel="noreferrer" className="font-mono text-fg-2 hover:text-steel">{st.base_url?.replace('http://', '')}</a>
          <button type="button" title={t('chrome.stopApp')} onClick={async () => { await api.appStop(repo); refresh(); }} className="ml-0.5 text-mute hover:text-fail"><Square size={10} /></button>
        </>
      ) : (
        <button type="button" disabled={busy} title={start.command} className="flex items-center gap-1 text-mute hover:text-fg"
          onClick={async () => { setBusy(true); try { await api.appStart(repo); } catch (e) { toast(String((e as Error).message), 'error'); } setBusy(false); refreshRepoTelemetry(repo); }}>
          {busy ? <Spinner size={10} /> : <Play size={10} />}{t('chrome.startApp')}
        </button>
      )}
    </div>
  );
}

export function ActivityBar() {
  const { t } = useI18n();
  const activity = useStore((s) => s.activity);
  const sidebar = useStore((s) => s.sidebar);
  const repo = useStore((s) => s.repo);
  const running = useStore((s) => s.jobs.filter((j) => j.status === 'running' && j.repo === repo).length);
  const item = (id: ActivityId, icon: React.ReactNode, title: string, badge?: number) => (
    <button key={id} type="button" title={title} aria-label={title} aria-pressed={sidebar && activity === id}
      onClick={() => setState(activity === id && sidebar ? { sidebar: false } : { activity: id, sidebar: true })}
      className={`relative flex h-11 w-11 items-center justify-center transition-colors ${sidebar && activity === id ? 'text-fg' : 'text-mute hover:text-fg-2'}`}>
      {sidebar && activity === id && <span className="absolute top-2 bottom-2 left-0 w-[2px] rounded-full bg-steel" />}
      {icon}
      {!!badge && <span className="absolute top-1.5 right-1.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-ember px-0.5 text-[9px] font-bold text-ink-0">{badge}</span>}
    </button>
  );
  return (
    <nav className="flex w-11 shrink-0 flex-col items-center border-r border-line bg-ink-1" aria-label={t('chrome.activity')}>
      {item('explorer', <ListChecks size={18} />, t('chrome.activity.flows'))}
      {item('coverage', <Radar size={18} />, t('chrome.activity.coverage'))}
      {item('runs', <Activity size={18} />, t('chrome.activity.runs'))}
      {item('jobs', <Bot size={18} />, t('chrome.activity.jobs'), running)}
      <div className="flex-1" />
      <button type="button" title={t('statusBar.shortcuts')} aria-label={t('statusBar.shortcuts')} onClick={() => setState({ shortcutsOpen: true })}
        className="flex h-10 w-11 items-center justify-center text-mute hover:text-fg-2">
        <Keyboard size={16} />
      </button>
      {repo && (
        <button type="button" title={t('common.settings')} aria-label={t('common.settings')} onClick={() => openTab('settings', repo, t('tab.settings'))} className="flex h-11 w-11 items-center justify-center text-mute hover:text-fg-2">
          <SettingsIcon size={17} />
        </button>
      )}
    </nav>
  );
}

export function TabBar() {
  const { t } = useI18n();
  const tabs = useStore((s) => s.tabs);
  const active = useStore((s) => s.activeTab);
  const drafts = useStore((s) => s.drafts);
  const ws = useStore((s) => s.ws);
  const live = useStore((s) => s.live);
  const latest = useStore((s) => s.latestRunByFlow);
  const runs = useStore((s) => s.runs);
  const [ctx, setCtx] = useState<{ key: string; x: number; y: number } | null>(null);
  if (tabs.length === 0) return null;

  const tabTitle = (tab: (typeof tabs)[number]) => {
    if (tab.kind === 'settings') return t('tab.settings');
    if (tab.kind === 'overview') return ws?.repo_name || t('tab.overview');
    return tab.title;
  };
  const tabIcon = (tab: (typeof tabs)[number]) => {
    if (tab.kind === 'overview') return <LayoutDashboard size={12} className="shrink-0 text-steel" />;
    if (tab.kind === 'settings') return <SettingsIcon size={12} className="shrink-0 text-mute" />;
    if (tab.kind === 'run') return <Activity size={12} className="shrink-0 text-tide" />;
    const liveRun = latest[tab.id] ? live[latest[tab.id]] : undefined;
    const last = runs.find((r) => r.flow_id === tab.id);
    const st = liveRun && (liveRun.status === 'running' || liveRun.status === 'queued') ? 'running' : liveRun?.status ?? last?.status;
    if (st === 'running') return <Spinner size={11} className="shrink-0 text-ember" />;
    if (st === 'passed' || st === 'failed' || st === 'error') {
      return <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: STATUS_COLOR[st] }} />;
    }
    return <FileCode2 size={12} className="shrink-0 text-mute" />;
  };

  return (
    <>
      <div className="flex h-9 shrink-0 items-end overflow-x-auto border-b border-line bg-ink-1" role="tablist">
        {tabs.map((tab) => {
          const saved = tab.kind === 'flow' ? ws?.flows.find((f) => f.id === tab.id)?.text : undefined;
          const dirty = tab.kind === 'flow' && drafts[tab.id] !== undefined && drafts[tab.id] !== saved;
          return (
            <div key={tab.key} role="tab" aria-selected={active === tab.key}
              className={`group flex h-9 max-w-[230px] shrink-0 cursor-pointer items-center gap-1.5 border-r border-line pr-1.5 pl-2.5 text-[12px] transition-colors ${active === tab.key ? 'bg-ink-0 text-fg shadow-[inset_0_2px_0_var(--color-steel)]' : 'text-mute hover:bg-ink-2/60 hover:text-fg-2'}`}
              onClick={() => setState({ activeTab: tab.key })}
              onAuxClick={(e) => e.button === 1 && requestCloseTab(tab.key)}
              onContextMenu={(e) => { e.preventDefault(); setCtx({ key: tab.key, x: e.clientX, y: e.clientY }); }}>
              {tabIcon(tab)}
              <span className="truncate">{tabTitle(tab)}</span>
              <button type="button" aria-label={t('common.close')} onClick={(e) => { e.stopPropagation(); requestCloseTab(tab.key); }}
                className={`flex h-4 w-4 shrink-0 items-center justify-center rounded hover:bg-ink-3 ${dirty ? '' : 'invisible group-hover:visible'}`}>
                {dirty ? <span className="h-1.5 w-1.5 rounded-full bg-ember group-hover:hidden" /> : null}
                <X size={11} className={dirty ? 'hidden group-hover:block' : ''} />
              </button>
            </div>
          );
        })}
      </div>
      {ctx && (
        <>
          <div className="fixed inset-0 z-40" onMouseDown={() => setCtx(null)} onContextMenu={(e) => { e.preventDefault(); setCtx(null); }} />
          <div role="menu" className="fixed z-50 w-48 rounded-lg border border-line-strong bg-ink-2 p-1 shadow-2xl shadow-black/40"
            style={{ left: Math.min(ctx.x, window.innerWidth - 200), top: Math.min(ctx.y, window.innerHeight - 130) }}>
            <button type="button" onClick={() => { const k = ctx.key; setCtx(null); requestCloseTab(k); }} className="flex w-full rounded px-2 py-1 text-left text-[12px] hover:bg-ink-3">{t('common.close')}</button>
            <button type="button" onClick={() => { const k = ctx.key; setCtx(null); closeOtherTabs(k); }} className="flex w-full rounded px-2 py-1 text-left text-[12px] hover:bg-ink-3">{t('tab.closeOthers')}</button>
            <button type="button" onClick={() => { setCtx(null); closeAllTabs(); }} className="flex w-full rounded px-2 py-1 text-left text-[12px] text-fail hover:bg-ink-3">{t('tab.closeAll')}</button>
          </div>
        </>
      )}
    </>
  );
}

export function StatusBar() {
  const { t } = useI18n();
  const repo = useStore((s) => s.repo);
  const ws = useStore((s) => s.ws);
  const scan = useStore((s) => s.scan);
  const runtime = useStore((s) => s.runtime);
  const appStatus = useStore((s) => s.appStatus);
  const activeTab = useStore((s) => s.activeTab);
  const cursor = useStore((s) => s.editorCursor);
  const wordWrap = useStore((s) => s.wordWrap);
  const stepRailOpen = useStore((s) => s.stepRailOpen);

  if (!repo || !ws) return null;

  const activeFlowId = activeTab?.startsWith('flow:') ? activeTab.slice(5) : null;
  const activeFlow = activeFlowId ? ws.flows.find((f) => f.id === activeFlowId) : null;
  const diags = activeFlow?.health?.diagnostics ?? [];
  const errCount = (activeFlow?.parse_error ? 1 : 0) + diags.filter((d) => d.severity === 'error').length;
  const warnCount = diags.filter((d) => d.severity === 'warning').length;
  const infoCount = diags.filter((d) => d.severity === 'info').length;
  const rtReady = !!runtime?.runtime.ready && !!runtime?.claude.available;

  return (
    <footer className="flex h-6 shrink-0 items-center gap-3 border-t border-line bg-ink-1 px-2.5 text-[11px] text-mute select-none">
      {scan?.git.branch && (
        <span className="flex items-center gap-1 text-fg-2">
          <GitBranch size={11} className="text-steel" />
          <span className="font-mono">{scan.git.branch}</span>
          {scan.git.dirty && <span className="text-ember">*</span>}
        </span>
      )}
      <button type="button" onClick={() => setState({ bottom: true, bottomTab: 'app' })}
        className="flex items-center gap-1 rounded px-1 hover:bg-ink-2 hover:text-fg-2" title={t('chrome.bottom.appLogs')}>
        <span className={`h-1.5 w-1.5 rounded-full ${appStatus?.running || ws.config.base_url ? 'bg-pass' : 'bg-mute'}`} />
        <span>{ws.config.base_url ? ws.config.base_url.replace(/^https?:\/\//, '') : appStatus?.running ? t('statusBar.appRunning') : t('statusBar.appStopped')}</span>
      </button>
      {activeFlow && (
        <span className="flex items-center gap-2">
          <span className={`flex items-center gap-1 ${errCount > 0 ? 'text-fail' : ''}`}><CircleAlert size={11} />{errCount}</span>
          <span className={`flex items-center gap-1 ${warnCount > 0 ? 'text-ember' : ''}`}><AlertTriangle size={11} />{warnCount}</span>
          {infoCount > 0 && <span className="flex items-center gap-1 text-steel"><Info size={11} />{infoCount}</span>}
        </span>
      )}

      <div className="flex-1" />

      {activeFlowId && cursor && cursor.flowId === activeFlowId && (
        <span className="flex items-center gap-2 font-mono text-fg-2">
          <span>{t('statusBar.lineCol', { line: cursor.line, col: cursor.col })}</span>
          {cursor.stepIndex !== null && <span className="rounded bg-ink-2 px-1 text-steel">{t('statusBar.step', { n: cursor.stepIndex + 1 })}</span>}
        </span>
      )}
      {activeFlow?.health && (
        <span className="font-mono text-fg-2" title={t('editor.determinismHint', { pct: activeFlow.health.determinism })}>
          {t('editor.determinism')} <b className={activeFlow.health.determinism === 100 ? 'text-pass' : 'text-steel'}>{activeFlow.health.determinism}%</b>
        </span>
      )}
      {activeFlowId && (
        <>
          <button type="button" onClick={() => setState({ wordWrap: !wordWrap })} title={t('statusBar.toggleWrap')}
            className={`flex items-center gap-1 rounded px-1 hover:bg-ink-2 ${wordWrap ? 'text-steel' : 'text-mute'}`}>
            <WrapText size={11} />
            <span className="hidden sm:inline">{wordWrap ? t('statusBar.wrapOn') : t('statusBar.wrapOff')}</span>
          </button>
          <button type="button" onClick={() => setState({ stepRailOpen: !stepRailOpen })} title={t('statusBar.toggleRail')}
            className={`flex items-center gap-1 rounded px-1 hover:bg-ink-2 ${stepRailOpen ? 'text-steel' : 'text-mute'}`}>
            <Columns2 size={11} />
            <span className="hidden md:inline">{t('editor.steps')}</span>
          </button>
        </>
      )}
      {runtime && (
        <button type="button" onClick={() => openTab('settings', repo, t('tab.settings'))}
          className="flex items-center gap-1 rounded px-1 hover:bg-ink-2 hover:text-fg-2"
          title={rtReady ? t('statusBar.runtimeReady') : t('statusBar.runtimeMissing')}>
          <span className={`h-1.5 w-1.5 rounded-full ${rtReady ? 'bg-pass' : 'bg-ember'}`} />
          <span className="hidden lg:inline">{rtReady ? 'Claude + PW' : t('statusBar.runtimeMissing')}</span>
        </button>
      )}
      <button type="button" onClick={() => setState({ shortcutsOpen: true })} title={t('statusBar.shortcuts')}
        className="flex items-center gap-0.5 rounded px-1 hover:bg-ink-2 hover:text-fg-2">
        <Keyboard size={11} />
      </button>
    </footer>
  );
}

export function BottomPanel() {
  const { t, dateLocale } = useI18n();
  const repo = useStore((s) => s.repo);
  const jobs = useStore((s) => s.jobs).filter((j) => j.repo === repo && (j.kind === 'run' || j.kind === 'batch'));
  const tab = useStore((s) => s.bottomTab);
  const app = useStore((s) => s.appStatus);
  const [sel, setSel] = useState<string | null>(null);
  const job = jobs.find((j) => j.id === sel) ?? jobs[0];
  const logRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (tab === 'app' && repo) api.appStatus(repo).then((appStatus) => setState({ appStatus })).catch(() => {});
  }, [tab, repo, jobs.length]);
  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
  }, [job?.logs.length]);
  return (
    <div className="flex h-full min-h-0 flex-col bg-ink-1">
      <div className="flex h-8 shrink-0 items-center gap-1 border-b border-line px-2">
        {(['activity', 'app'] as const).map((bt) => (
          <button key={bt} type="button" onClick={() => setState({ bottomTab: bt })} className={`rounded px-2 py-0.5 text-[12px] ${tab === bt ? 'bg-ink-3 text-fg' : 'text-mute hover:text-fg-2'}`}>
            {bt === 'activity' ? t('chrome.bottom.runLogs') : t('chrome.bottom.appLogs')}
          </button>
        ))}
        <div className="flex-1" />
        <IconButton icon={<X size={13} />} title={t('chrome.bottom.close')} onClick={() => setState({ bottom: false })} />
      </div>
      {tab === 'activity' ? (
        <div className="flex min-h-0 flex-1">
          <ul className="w-56 shrink-0 overflow-auto border-r border-line py-1">
            {jobs.length === 0 && <li className="px-3 py-2 text-[12px] text-mute">{t('chrome.bottom.noRuns')}</li>}
            {jobs.slice(0, 30).map((j) => (
              <li key={j.id}>
                <button type="button" onClick={() => setSel(j.id)} className={`flex w-full items-center gap-2 px-3 py-1 text-left text-[12px] hover:bg-ink-2 ${job?.id === j.id ? 'bg-ink-2' : ''}`}>
                  <JobIcon job={j} /><span className="truncate">{j.title}</span>
                </button>
              </li>
            ))}
          </ul>
          <div ref={logRef} className="min-w-0 flex-1 overflow-auto p-2 font-mono text-[11.5px] leading-relaxed">
            {job?.logs.map((l, i) => (
              <div key={i} className={l.level === 'error' ? 'text-fail' : l.level === 'warn' ? 'text-ember' : l.level === 'ai' ? 'text-[#ffd59a]' : l.level === 'tool' ? 'text-steel' : 'text-fg-2'}>
                <span className="mr-2 text-[#4d5a77]">{new Date(l.at).toLocaleTimeString(dateLocale)}</span>{l.message}
              </div>
            ))}
            {job?.error && <div className="text-fail">{job.error}</div>}
            {job?.status === 'succeeded' && job.result?.run_id && (
              <button type="button" className="mt-1 text-steel hover:underline" onClick={() => openTab('run', job.result.run_id, t('tab.run', { id: job.flow_id ?? '' }))}>{t('chrome.bottom.openReport')}</button>
            )}
          </div>
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-auto p-2 font-mono text-[11.5px] text-fg-2">
          {app?.running ? (
            <>
              <div className="mb-1 text-mute">{t('chrome.bottom.appLine', { cmd: app.command ?? '', pid: app.pid ?? '-', url: app.base_url ?? '' })}</div>
              {app.logs.map((l, i) => <div key={i}>{l}</div>)}
            </>
          ) : <div className="text-mute">{t('chrome.bottom.appNotRunning')}</div>}
        </div>
      )}
    </div>
  );
}

export function Toasts() {
  const toasts = useStore((s) => s.toasts);
  return (
    <div className="pointer-events-none fixed right-4 bottom-9 z-[60] flex w-96 flex-col gap-2" aria-live="polite">
      {toasts.map((item) => (
        <div key={item.id} className="pointer-events-auto flex items-start gap-2 rounded-lg border border-line-strong bg-ink-2 px-3 py-2 text-[12.5px] shadow-xl shadow-black/40">
          {item.kind === 'error' ? <CircleAlert size={14} className="mt-0.5 shrink-0 text-fail" /> : item.kind === 'success' ? <CheckCircle2 size={14} className="mt-0.5 shrink-0 text-pass" /> : <Info size={14} className="mt-0.5 shrink-0 text-steel" />}
          <span className="min-w-0 flex-1 whitespace-pre-wrap">{item.text}</span>
          {item.action && (
            <button type="button" onClick={() => { dismissToast(item.id); item.action!.run(); }}
              className="shrink-0 rounded bg-steel-dim px-2 py-0.5 text-[11.5px] font-semibold text-steel hover:brightness-125">{item.action.label}</button>
          )}
          <button type="button" onClick={() => dismissToast(item.id)} className="mt-0.5 shrink-0 text-mute hover:text-fg"><X size={12} /></button>
        </div>
      ))}
    </div>
  );
}

export function Landing() {
  const { t } = useI18n();
  const info = useStore((s) => s.info);
  const [path, setPath] = useState('');
  const [analyze, setAnalyze] = useState(true);
  return (
    <div className="flex h-full items-center justify-center overflow-auto p-8">
      <div className="w-full max-w-xl">
        <div className="mb-8 flex items-center gap-3">
          <Logo size={42} framed />
          <div>
            <h1 className="text-[22px] font-semibold tracking-tight">{t('landing.headline')}</h1>
            <p className="text-[13px] text-mute">{t('landing.subtitle')}</p>
          </div>
        </div>
        <form onSubmit={(e) => { e.preventDefault(); if (path.trim()) registerRepo({ path: path.trim(), analyze }); }}
          className="rounded-xl border border-line bg-ink-1 p-5">
          <label className="block text-[13px] font-semibold">{t('landing.registerTitle')}</label>
          <p className="mt-0.5 text-[12px] text-mute">
            {t('landing.registerDesc')} <span className="font-mono text-fg-2">.cc-e2e/</span>{t('landing.registerDescSuffix')}
          </p>
          <div className="mt-3 flex gap-2">
            <input value={path} onChange={(e) => setPath(e.target.value)} placeholder="~/src/my-app" autoFocus
              className="min-w-0 flex-1 rounded-md border border-line-strong bg-ink-0 px-3 py-1.5 font-mono text-[13px] outline-none focus:border-steel" />
            <Button variant="subtle" icon={<FolderOpen size={14} />} onClick={() => registerRepo({ pick_dialog: true, analyze })}>{t('landing.browse')}</Button>
            <Button variant="primary" type="submit" disabled={!path.trim()}>{t('landing.register')}</Button>
          </div>
          <label className="mt-3 flex items-center gap-2 text-[12px] text-fg-2">
            <input type="checkbox" checked={analyze} onChange={(e) => setAnalyze(e.target.checked)} className="accent-[var(--color-steel)]" />
            {t('landing.analyzeOnAdd')}
          </label>
        </form>
        {(info?.repos.length ?? 0) > 0 && (
          <div className="mt-6">
            <div className="mb-2 text-[12px] font-semibold text-fg-2">{t('landing.registered')}</div>
            <ul className="space-y-1">
              {info!.repos.map((r) => (
                <li key={r.path}>
                  <button type="button" onClick={() => selectRepo(r.path)} className="flex w-full items-center gap-3 rounded-md px-3 py-2 text-left hover:bg-ink-1">
                    <FolderGit2 size={15} className="shrink-0 text-steel" />
                    <span className="min-w-0 flex-1">
                      <span className="block text-[13px]">{r.name}</span>
                      <span className="block truncate font-mono text-[11px] text-mute">{r.remote ?? r.path}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}

/** アプリ内の確認・入力ダイアログ。 */
export function Dialog() {
  const { t } = useI18n();
  const d = useStore((s) => s.dialog);
  const [value, setValue] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const okRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!d) return;
    setValue(d.input ?? '');
    setTimeout(() => {
      if (d.input !== undefined) inputRef.current?.select();
      else okRef.current?.focus();
    }, 0);
  }, [d]);
  if (!d) return null;
  const error = d.input !== undefined && d.validate ? d.validate(value.trim()) : null;
  const close = (v: string | boolean | null) => {
    setState({ dialog: null });
    d.resolve(v);
  };
  const ok = () => {
    if (error) return;
    close(d.input !== undefined ? value.trim() : true);
  };
  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-ink-0/70 p-6" onMouseDown={() => close(null)}>
      <div role="alertdialog" aria-modal="true" aria-label={d.title} onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') close(null);
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); ok(); }
        }}
        className="w-full max-w-md rounded-xl border border-line-strong bg-ink-1 p-5 shadow-2xl shadow-black/50">
        <div className="text-[14px] font-semibold">{d.title}</div>
        {d.body && <p className="mt-1.5 text-[12.5px] leading-relaxed text-fg-2">{d.body}</p>}
        {d.input !== undefined && (
          <div className="mt-3">
            <input ref={inputRef} value={value} onChange={(e) => setValue(e.target.value)}
              className={`w-full rounded-md border bg-ink-0 px-2.5 py-1.5 font-mono text-[13px] outline-none ${error ? 'border-fail' : 'border-line-strong focus:border-steel'}`} />
            <div className={`mt-1 text-[11.5px] ${error ? 'text-fail' : 'text-mute'}`}>{error ?? d.inputHint}</div>
          </div>
        )}
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="ghost" onClick={() => close(null)}>{t('common.cancel')}</Button>
          <button ref={okRef} type="button" onClick={ok} disabled={!!error}
            className={`inline-flex h-7 items-center rounded-md px-3 text-[13px] font-semibold disabled:opacity-40 ${d.danger ? 'bg-fail text-ink-0 hover:brightness-110' : 'bg-steel text-ink-0 hover:brightness-110'}`}>
            {d.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
