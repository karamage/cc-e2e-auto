// ステップの表示用ヘルパー（Rust 側の describe と同じ表現）。
import { t } from './i18n';
import type { Locator, Step, StepSource, StepStatus } from './types';

export function describeLocator(l?: Locator): string {
  if (!l) return '';
  let s = '';
  if (l.role) s = l.name !== undefined ? `${l.role} “${l.name}”` : l.role;
  else if (l.label !== undefined) s = t('step.loc.label', { v: l.label });
  else if (l.placeholder !== undefined) s = `placeholder “${l.placeholder}”`;
  else if (l.text !== undefined) s = t('step.loc.text', { v: l.text });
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
  if (e.url) parts.push(t('step.expect.url', { url: e.url }));
  if (e.titleIs) parts.push(t('step.expect.title', { title: e.titleIs }));
  const target = describeLocator(e);
  if (target) {
    if (e.hasText !== undefined) parts.push(t('step.expect.hasText', { target, text: e.hasText }));
    else if (e.contains !== undefined) parts.push(t('step.expect.contains', { target, text: e.contains }));
    else if (e.value !== undefined) parts.push(t('step.expect.value', { target, value: e.value }));
    else if (e.count !== undefined) parts.push(t('step.expect.count', { target, count: e.count }));
    else if (e.hidden || e.visible === false) parts.push(t('step.expect.hidden', { target }));
    else if (e.enabled !== undefined) parts.push(t(e.enabled ? 'step.expect.enabled' : 'step.expect.disabled', { target }));
    else if (e.checked !== undefined) parts.push(t(e.checked ? 'step.expect.checked' : 'step.expect.unchecked', { target }));
    else parts.push(t('step.expect.visible', { target }));
  }
  return parts.join(t('step.expect.sep'));
}

export function describeStep(s: Step): string {
  const a = s as any;
  switch (s.kind) {
    case 'open': return a.url;
    case 'act': return a.instruction;
    case 'assert': return a.claim;
    case 'fill': return t('step.desc.fill', { target: describeLocator(a.target), value: a.value });
    case 'select': return t('step.desc.select', { target: describeLocator(a.target), option: a.option });
    case 'press': return a.target ? t('step.desc.pressOn', { target: describeLocator(a.target), key: a.key }) : a.key;
    case 'scroll': return a.target ? describeLocator(a.target) : t('step.desc.scrollPage');
    case 'expect': return describeExpect(a.expect);
    case 'wait': return a.expect ? describeExpect(a.expect) : `${a.ms}ms`;
    case 'screenshot': return a.name;
    default: return describeLocator(a.target);
  }
}

const KEYWORD_KEYS = {
  open: 'step.kw.open',
  act: 'step.kw.act',
  assert: 'step.kw.assert',
  click: 'step.kw.click',
  dbl_click: 'step.kw.dbl_click',
  dblclick: 'step.kw.dbl_click',
  fill: 'step.kw.fill',
  press: 'step.kw.press',
  select: 'step.kw.select',
  check: 'step.kw.check',
  uncheck: 'step.kw.uncheck',
  hover: 'step.kw.hover',
  scroll: 'step.kw.scroll',
  expect: 'step.kw.expect',
  wait: 'step.kw.wait',
  screenshot: 'step.kw.screenshot',
} as const;

export function keywordLabel(kind: string): string {
  const k = KEYWORD_KEYS[kind as keyof typeof KEYWORD_KEYS];
  return k ? t(k) : kind;
}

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

const SOURCE_KEYS: Record<StepSource, `source.${StepSource}`> = {
  deterministic: 'source.deterministic',
  replayed: 'source.replayed',
  ai: 'source.ai',
  handed_off: 'source.handed_off',
  ai_judge: 'source.ai_judge',
};

export function sourceLabel(src: StepSource): string {
  return t(SOURCE_KEYS[src]);
}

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
  if (d < 60) return t('time.justNow');
  if (d < 3600) return t('time.minutesAgo', { n: Math.floor(d / 60) });
  if (d < 86400) return t('time.hoursAgo', { n: Math.floor(d / 3600) });
  return t('time.daysAgo', { n: Math.floor(d / 86400) });
}
