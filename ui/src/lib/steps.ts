// ステップの表示用ヘルパー（Rust 側の describe と同じ表現）。
import type { Locator, Step, StepSource, StepStatus } from './types';

export function describeLocator(l?: Locator): string {
  if (!l) return '';
  let s = '';
  if (l.role) s = l.name !== undefined ? `${l.role} “${l.name}”` : l.role;
  else if (l.label !== undefined) s = `ラベル “${l.label}”`;
  else if (l.placeholder !== undefined) s = `placeholder “${l.placeholder}”`;
  else if (l.text !== undefined) s = `テキスト “${l.text}”`;
  else if (l.testId !== undefined) s = `testId “${l.testId}”`;
  else if (l.alt !== undefined) s = `alt “${l.alt}”`;
  else if (l.title !== undefined) s = `title “${l.title}”`;
  else if (l.css !== undefined) s = `css ${l.css}`;
  else if (l.target !== undefined) s = `“${l.target}”`;
  if (l.nth !== undefined) s += ` [${l.nth}]`;
  if (l.within) s = `${describeLocator(l.within)} › ${s}`;
  return s;
}

function describeExpect(e: any): string {
  const parts: string[] = [];
  if (e.url) parts.push(`URL が ${e.url}`);
  if (e.titleIs) parts.push(`タイトルが “${e.titleIs}”`);
  const t = describeLocator(e);
  if (t) {
    if (e.hasText !== undefined) parts.push(`${t} が “${e.hasText}”`);
    else if (e.contains !== undefined) parts.push(`${t} に “${e.contains}” を含む`);
    else if (e.value !== undefined) parts.push(`${t} の値が “${e.value}”`);
    else if (e.count !== undefined) parts.push(`${t} が ${e.count} 件`);
    else if (e.hidden || e.visible === false) parts.push(`${t} が非表示`);
    else if (e.enabled !== undefined) parts.push(`${t} が${e.enabled ? '有効' : '無効'}`);
    else if (e.checked !== undefined) parts.push(`${t} が${e.checked ? 'オン' : 'オフ'}`);
    else parts.push(`${t} が表示`);
  }
  return parts.join('、');
}

export function describeStep(s: Step): string {
  const a = s as any;
  switch (s.kind) {
    case 'open': return a.url;
    case 'act': return a.instruction;
    case 'assert': return a.claim;
    case 'fill': return `${describeLocator(a.target)} に “${a.value}”`;
    case 'select': return `${describeLocator(a.target)} で “${a.option}”`;
    case 'press': return a.target ? `${describeLocator(a.target)} で ${a.key}` : a.key;
    case 'scroll': return a.target ? describeLocator(a.target) : 'ページ';
    case 'expect': return describeExpect(a.expect);
    case 'wait': return a.expect ? describeExpect(a.expect) : `${a.ms}ms`;
    case 'screenshot': return a.name;
    default: return describeLocator(a.target);
  }
}

export const KEYWORD_LABEL: Record<string, string> = {
  open: '開く', act: '操作', assert: '確認', click: 'クリック', dbl_click: 'ダブルクリック', fill: '入力', press: 'キー',
  select: '選択', check: 'オン', uncheck: 'オフ', hover: 'ホバー', scroll: 'スクロール', expect: '検証', wait: '待機', screenshot: '撮影',
};

export type StepClass = 'ai-act' | 'ai-assert' | 'verify' | 'action';
export function stepClass(kind: string): StepClass {
  if (kind === 'act') return 'ai-act';
  if (kind === 'assert') return 'ai-assert';
  if (kind === 'expect' || kind === 'wait') return 'verify';
  return 'action';
}

/** レールの色: 決定論 = steel、AI = ember、検証 = 明るい steel */
export function railColor(kind: string, cached: boolean): string {
  const c = stepClass(kind);
  if (c === 'ai-act') return cached ? 'var(--color-tide)' : 'var(--color-ember)';
  if (c === 'ai-assert') return 'var(--color-orchid)';
  if (c === 'verify') return 'var(--color-steel)';
  return '#3d6a9a';
}

export const SOURCE_LABEL: Record<StepSource, string> = {
  deterministic: '決定論', replayed: 'キャッシュ再生', ai: 'AI 解決', handed_off: 'AI に引き継ぎ', ai_judge: 'AI 判定',
};
export const SOURCE_COLOR: Record<StepSource, string> = {
  deterministic: 'var(--color-steel)', replayed: 'var(--color-tide)', ai: 'var(--color-ember)', handed_off: '#ff9a5a', ai_judge: 'var(--color-orchid)',
};
export const STATUS_COLOR: Record<StepStatus | string, string> = {
  passed: 'var(--color-pass)', failed: 'var(--color-fail)', running: 'var(--color-ember)', pending: '#3a4560', skipped: '#3a4560',
  error: 'var(--color-fail)', cancelled: 'var(--color-mute)', queued: 'var(--color-mute)',
};

export function fmtMs(ms: number) {
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60_000)}m${Math.round((ms % 60_000) / 1000)}s`;
}
export function fmtAgo(iso: string) {
  const d = (Date.now() - new Date(iso).getTime()) / 1000;
  if (d < 60) return 'たった今';
  if (d < 3600) return `${Math.floor(d / 60)} 分前`;
  if (d < 86400) return `${Math.floor(d / 3600)} 時間前`;
  return `${Math.floor(d / 86400)} 日前`;
}
