// アプリ全体の状態（小さな外部ストア + useSyncExternalStore + レイアウト永続化）。
import { useSyncExternalStore } from 'react';
import type {
  AppStatus, Job, Lang, LangPref, RepoScan, RunStatus, RunSummary, RuntimeInfo, StateInfo, StepResult, Workspace,
} from './types';

function initialLangPref(): LangPref {
  try {
    const v = localStorage.getItem('cc-e2e-lang');
    if (v === 'ja' || v === 'en' || v === 'auto') return v;
  } catch { /* ignore */ }
  return 'auto';
}
function initialLang(pref: LangPref): Lang {
  if (pref === 'ja' || pref === 'en') return pref;
  if (typeof navigator !== 'undefined' && (navigator.language || '').toLowerCase().startsWith('ja')) return 'ja';
  return 'en';
}
const initPref = initialLangPref();
const initLang = initialLang(initPref);
if (typeof document !== 'undefined') document.documentElement.lang = initLang;

interface LayoutPrefs {
  sidebar: boolean;
  aiPanel: boolean;
  stepRailOpen: boolean;
  wordWrap: boolean;
  sidebarWidth: number;
  aiPanelWidth: number;
  bottomHeight: number;
  railWidth: number;
}

const LAYOUT_KEY = 'cc-e2e-layout-v1';
function loadLayoutPrefs(): LayoutPrefs {
  const wide = typeof window === 'undefined' ? true : window.innerWidth >= 1320;
  const defaults: LayoutPrefs = {
    sidebar: true,
    aiPanel: wide,
    stepRailOpen: true,
    wordWrap: true,
    sidebarWidth: 248,
    aiPanelWidth: 332,
    bottomHeight: 220,
    railWidth: 348,
  };
  try {
    const raw = localStorage.getItem(LAYOUT_KEY);
    if (!raw) return defaults;
    const p = JSON.parse(raw) as Partial<LayoutPrefs>;
    return {
      sidebar: typeof p.sidebar === 'boolean' ? p.sidebar : defaults.sidebar,
      aiPanel: typeof p.aiPanel === 'boolean' ? p.aiPanel : defaults.aiPanel,
      stepRailOpen: typeof p.stepRailOpen === 'boolean' ? p.stepRailOpen : defaults.stepRailOpen,
      wordWrap: typeof p.wordWrap === 'boolean' ? p.wordWrap : defaults.wordWrap,
      sidebarWidth: typeof p.sidebarWidth === 'number' ? Math.min(460, Math.max(196, p.sidebarWidth)) : defaults.sidebarWidth,
      aiPanelWidth: typeof p.aiPanelWidth === 'number' ? Math.min(540, Math.max(280, p.aiPanelWidth)) : defaults.aiPanelWidth,
      bottomHeight: typeof p.bottomHeight === 'number' ? Math.min(480, Math.max(130, p.bottomHeight)) : defaults.bottomHeight,
      railWidth: typeof p.railWidth === 'number' ? Math.min(640, Math.max(260, p.railWidth)) : defaults.railWidth,
    };
  } catch {
    return defaults;
  }
}
function saveLayoutPrefs(s: AppState) {
  try {
    const payload: LayoutPrefs = {
      sidebar: s.sidebar,
      aiPanel: s.aiPanel,
      stepRailOpen: s.stepRailOpen,
      wordWrap: s.wordWrap,
      sidebarWidth: s.sidebarWidth,
      aiPanelWidth: s.aiPanelWidth,
      bottomHeight: s.bottomHeight,
      railWidth: s.railWidth,
    };
    localStorage.setItem(LAYOUT_KEY, JSON.stringify(payload));
  } catch { /* ignore */ }
}

const initLayout = loadLayoutPrefs();

export type TabKind = 'overview' | 'flow' | 'run' | 'settings';
export interface Tab { key: string; kind: TabKind; id: string; title: string }
export type Activity = 'explorer' | 'coverage' | 'runs' | 'jobs';

export interface LiveRun {
  runId: string; flowId: string; jobId?: string; status: RunStatus; current: number | null;
  steps: Record<number, StepResult>; total: number; artifactBase?: string; logs: { level: string; message: string }[];
}

export interface DiffProposal {
  title: string; summary?: string; flowId: string; before: string; after: string;
  notes?: string[];
  /** 複数ファイルの計画（新規フロー＋プロファイル更新など）。あればサーバーで適用する */
  plan?: import('./types').TransactionPlan;
  /** 適用後に開くフロー */
  openAfter?: string;
}

export interface Toast { id: number; kind: 'info' | 'error' | 'success'; text: string; action?: { label: string; run: () => void } }

/** アプリ内の確認・入力ダイアログ（WKWebView では window.confirm / prompt が使えないため） */
export interface DialogReq {
  title: string;
  body?: string;
  confirmLabel: string;
  danger?: boolean;
  /** 指定すると入力欄を出す（初期値） */
  input?: string;
  inputHint?: string;
  validate?: (v: string) => string | null;
  resolve: (v: string | boolean | null) => void;
}

export interface EditorCursor {
  flowId: string;
  line: number;
  col: number;
  stepIndex: number | null;
  selectionText: string;
  selectionLines: [number, number] | null;
}

export interface SecretStatus {
  name: string;
  stored: boolean;
  in_env: boolean;
  used_by: string[];
}

export interface AppState {
  info: StateInfo | null;
  lang: Lang;
  langPref: LangPref;
  repo: string | null;
  ws: Workspace | null;
  scan: RepoScan | null;
  runtime: RuntimeInfo | null;
  appStatus: AppStatus | null;
  secretsList: SecretStatus[];
  runs: RunSummary[];
  jobs: Job[];
  live: Record<string, LiveRun>;
  latestRunByFlow: Record<string, string>;
  tabs: Tab[];
  activeTab: string | null;
  drafts: Record<string, string>;
  activity: Activity;
  sidebar: boolean;
  aiPanel: boolean;
  bottom: boolean;
  bottomTab: 'activity' | 'app';
  stepRailOpen: boolean;
  wordWrap: boolean;
  sidebarWidth: number;
  aiPanelWidth: number;
  bottomHeight: number;
  railWidth: number;
  aiJob: string | null;
  palette: boolean;
  shortcutsOpen: boolean;
  cacheModalFlowId: string | null;
  exportModalFlowId: string | null;
  diff: DiffProposal | null;
  toasts: Toast[];
  focusStep: { flowId: string; index: number; nonce: number } | null;
  editorCursor: EditorCursor | null;
  inlineEdit: boolean;
  inlineEditPrompt: string;
  inlineEditScope: { label: string; selection?: string } | null;
  inlineEditJobId: string | null;
  dialog: DialogReq | null;
}

const PERSISTED_KEYS: (keyof LayoutPrefs)[] = [
  'sidebar', 'aiPanel', 'stepRailOpen', 'wordWrap', 'sidebarWidth', 'aiPanelWidth', 'bottomHeight', 'railWidth',
];

let state: AppState = {
  info: null, lang: initLang, langPref: initPref, repo: null, ws: null, scan: null, runtime: null, appStatus: null,
  secretsList: [], runs: [], jobs: [], live: {}, latestRunByFlow: {}, tabs: [], activeTab: null, drafts: {},
  activity: 'explorer',
  sidebar: initLayout.sidebar,
  aiPanel: initLayout.aiPanel,
  bottom: false,
  bottomTab: 'activity',
  stepRailOpen: initLayout.stepRailOpen,
  wordWrap: initLayout.wordWrap,
  sidebarWidth: initLayout.sidebarWidth,
  aiPanelWidth: initLayout.aiPanelWidth,
  bottomHeight: initLayout.bottomHeight,
  railWidth: initLayout.railWidth,
  aiJob: null, palette: false, shortcutsOpen: false, cacheModalFlowId: null, exportModalFlowId: null,
  diff: null, toasts: [], focusStep: null, editorCursor: null,
  inlineEdit: false, inlineEditPrompt: '', inlineEditScope: null, inlineEditJobId: null, dialog: null,
};
const listeners = new Set<() => void>();

export function getState() {
  return state;
}
export function setState(patch: Partial<AppState> | ((s: AppState) => Partial<AppState>)) {
  const p = typeof patch === 'function' ? patch(state) : patch;
  // モーダル/パレットが重ならないように相互排他にする
  const extra: Partial<AppState> = {};
  if (p.palette === true) { extra.shortcutsOpen = false; extra.cacheModalFlowId = null; extra.exportModalFlowId = null; }
  if (p.shortcutsOpen === true) { extra.palette = false; extra.cacheModalFlowId = null; extra.exportModalFlowId = null; }
  if (p.cacheModalFlowId) { extra.palette = false; extra.shortcutsOpen = false; extra.exportModalFlowId = null; }
  if (p.exportModalFlowId) { extra.palette = false; extra.shortcutsOpen = false; extra.cacheModalFlowId = null; }
  if (p.diff) { extra.palette = false; extra.shortcutsOpen = false; extra.cacheModalFlowId = null; extra.exportModalFlowId = null; }
  state = { ...state, ...extra, ...p };
  if (PERSISTED_KEYS.some((k) => k in p)) saveLayoutPrefs(state);
  listeners.forEach((l) => l());
}
export function useStore<T>(sel: (s: AppState) => T): T {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => sel(state),
  );
}

let toastSeq = 0;
export function toast(text: string, kind: Toast['kind'] = 'info', action?: Toast['action']) {
  const id = ++toastSeq;
  setState((s) => ({ toasts: [...s.toasts, { id, kind, text, action }] }));
  setTimeout(() => dismissToast(id), action ? 9000 : kind === 'error' ? 7000 : 3500);
}
export function dismissToast(id: number) {
  setState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
}

/** 確認ダイアログ。OK なら true */
export function confirmDialog(opts: Omit<DialogReq, 'resolve' | 'input'>): Promise<boolean> {
  return new Promise((resolve) => setState({ dialog: { ...opts, resolve: (v) => resolve(v === true) } }));
}
/** 入力ダイアログ。キャンセルなら null */
export function promptDialog(opts: Omit<DialogReq, 'resolve'> & { input: string }): Promise<string | null> {
  return new Promise((resolve) => setState({ dialog: { ...opts, resolve: (v) => resolve(typeof v === 'string' ? v : null) } }));
}

export function openTab(kind: TabKind, id: string, title: string) {
  const key = `${kind}:${id}`;
  setState((s) => ({
    tabs: s.tabs.some((t) => t.key === key) ? s.tabs.map((t) => (t.key === key ? { ...t, title } : t)) : [...s.tabs, { key, kind, id, title }],
    activeTab: key,
  }));
}
export function closeTab(key: string) {
  setState((s) => {
    const idx = s.tabs.findIndex((t) => t.key === key);
    const tabs = s.tabs.filter((t) => t.key !== key);
    const activeTab = s.activeTab === key ? (tabs[Math.max(0, idx - 1)]?.key ?? null) : s.activeTab;
    return { tabs, activeTab };
  });
}
export function closeOtherTabs(key: string) {
  setState((s) => ({
    tabs: s.tabs.filter((t) => t.key === key),
    activeTab: key,
  }));
}
export function closeAllTabs() {
  setState({ tabs: [], activeTab: null });
}
export function upsertJob(job: Job) {
  setState((s) => {
    const exists = s.jobs.some((j) => j.id === job.id);
    const jobs = exists ? s.jobs.map((j) => (j.id === job.id ? { ...job, logs: job.logs.length ? job.logs : j.logs } : j)) : [job, ...s.jobs];
    return { jobs };
  });
}
