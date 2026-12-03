// アプリ全体の状態（小さな外部ストア + useSyncExternalStore）。
import { useSyncExternalStore } from 'react';
import type { Job, Lang, LangPref, RunStatus, StateInfo, StepResult, Workspace } from './types';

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

export type TabKind = 'overview' | 'flow' | 'run' | 'settings';
export interface Tab { key: string; kind: TabKind; id: string; title: string }
export type Activity = 'explorer' | 'coverage' | 'runs' | 'jobs';

export interface LiveRun {
  runId: string; flowId: string; jobId?: string; status: RunStatus; current: number | null;
  steps: Record<number, StepResult>; total: number; artifactBase?: string; logs: { level: string; message: string }[];
}

export interface DiffProposal {
  title: string; summary?: string; flowId: string; before: string; after: string;
  /** 適用時に呼ぶ（既定はエディタへの反映と保存） */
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

export interface AppState {
  info: StateInfo | null;
  lang: Lang;
  langPref: LangPref;
  repo: string | null;
  ws: Workspace | null;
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
  aiJob: string | null;
  palette: boolean;
  diff: DiffProposal | null;
  toasts: Toast[];
  focusStep: { flowId: string; index: number; nonce: number } | null;
  inlineEdit: boolean;
  dialog: DialogReq | null;
}

let state: AppState = {
  info: null, lang: initLang, langPref: initPref, repo: null, ws: null, jobs: [], live: {}, latestRunByFlow: {}, tabs: [], activeTab: null, drafts: {},
  activity: 'explorer', sidebar: true, aiPanel: true, bottom: false, bottomTab: 'activity', aiJob: null, palette: false,
  diff: null, toasts: [], focusStep: null, inlineEdit: false, dialog: null,
};
const listeners = new Set<() => void>();

export function getState() {
  return state;
}
export function setState(patch: Partial<AppState> | ((s: AppState) => Partial<AppState>)) {
  const p = typeof patch === 'function' ? patch(state) : patch;
  state = { ...state, ...p };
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
  setTimeout(() => dismissToast(id), action ? 8000 : kind === 'error' ? 7000 : 3500);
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
export function upsertJob(job: Job) {
  setState((s) => {
    const exists = s.jobs.some((j) => j.id === job.id);
    const jobs = exists ? s.jobs.map((j) => (j.id === job.id ? { ...job, logs: job.logs.length ? job.logs : j.logs } : j)) : [job, ...s.jobs];
    return { jobs };
  });
}
