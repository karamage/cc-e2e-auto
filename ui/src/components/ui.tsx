// 小さな UI 部品。
import type { ReactNode } from 'react';
import { Loader2 } from 'lucide-react';
import { useI18n } from '../lib/i18n';

type BtnVariant = 'primary' | 'ghost' | 'subtle' | 'danger' | 'ember';
export function Button({ children, onClick, variant = 'subtle', disabled, title, icon, className = '', type = 'button', size = 'md' }: {
  children?: ReactNode; onClick?: () => void; variant?: BtnVariant; disabled?: boolean; title?: string; icon?: ReactNode;
  className?: string; type?: 'button' | 'submit'; size?: 'sm' | 'md';
}) {
  const v: Record<BtnVariant, string> = {
    primary: 'bg-steel text-ink-0 hover:brightness-110 font-semibold',
    ember: 'bg-ember text-ink-0 hover:brightness-110 font-semibold',
    subtle: 'bg-ink-3 text-fg hover:bg-line-strong border border-line-strong',
    ghost: 'text-fg-2 hover:bg-ink-3 hover:text-fg',
    danger: 'text-fail hover:bg-fail-dim',
  };
  const sz = size === 'sm' ? 'h-6 px-2 text-[12px] gap-1' : 'h-7 px-2.5 gap-1.5';
  return (
    <button type={type} title={title} disabled={disabled} onClick={onClick}
      className={`inline-flex items-center rounded-md whitespace-nowrap transition-colors disabled:pointer-events-none disabled:opacity-40 ${sz} ${v[variant]} ${className}`}>
      {icon}
      {children}
    </button>
  );
}

export function IconButton({ icon, onClick, title, active, disabled, className = '' }: { icon: ReactNode; onClick?: () => void; title: string; active?: boolean; disabled?: boolean; className?: string }) {
  return (
    <button type="button" title={title} aria-label={title} onClick={onClick} disabled={disabled}
      className={`inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors disabled:pointer-events-none disabled:opacity-40 ${active ? 'bg-ink-3 text-fg' : 'text-mute hover:bg-ink-3 hover:text-fg'} ${className}`}>
      {icon}
    </button>
  );
}

export function Spinner({ size = 14, className = '' }: { size?: number; className?: string }) {
  const { t } = useI18n();
  return <Loader2 size={size} className={`spin ${className}`} aria-label={t('common.working')} />;
}

export function Dot({ color, pulse }: { color: string; pulse?: boolean }) {
  return <span className={`inline-block h-2 w-2 shrink-0 rounded-full ${pulse ? 'cm-step-running' : ''}`} style={{ background: color }} />;
}

export function Pill({ children, color, title }: { children: ReactNode; color: string; title?: string }) {
  return (
    <span title={title} className="inline-flex items-center gap-1 rounded px-1.5 py-px text-[11px] leading-4 whitespace-nowrap"
      style={{ color, background: `color-mix(in srgb, ${color} 14%, transparent)`, boxShadow: `inset 0 0 0 1px color-mix(in srgb, ${color} 28%, transparent)` }}>
      {children}
    </span>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="rounded border border-line-strong bg-ink-2 px-1 font-mono text-[10px] text-fg-2">{children}</kbd>;
}

export function Empty({ icon, title, children, action }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-6 py-10 text-center">
      {icon && <div className="text-mute">{icon}</div>}
      <div className="font-semibold text-fg">{title}</div>
      {children && <div className="max-w-sm text-[12px] text-mute">{children}</div>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

/** 決定論性メーター: 決定論（steel）とキャッシュ済み act（tide）と AI（ember）の比率 */
export function DeterminismBar({ det, cached, ai, judge, height = 4 }: { det: number; cached: number; ai: number; judge: number; height?: number }) {
  const { t } = useI18n();
  const total = det + cached + ai + judge || 1;
  const seg = (n: number, c: string, label: string) => n > 0 && <span title={`${label}: ${n}`} style={{ width: `${(n / total) * 100}%`, background: c }} />;
  return (
    <div className="flex w-full overflow-hidden rounded-full bg-ink-3" style={{ height }}>
      {seg(det, 'var(--color-steel)', t('det.deterministic'))}
      {seg(cached, 'var(--color-tide)', t('det.cachedAct'))}
      {seg(ai, 'var(--color-ember)', t('det.uncachedAct'))}
      {seg(judge, 'var(--color-orchid)', t('det.aiAssert'))}
    </div>
  );
}

export function SectionTitle({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    <div className="flex h-8 items-center justify-between px-3 text-[12px] font-semibold text-fg-2">
      <span>{children}</span>
      {right}
    </div>
  );
}
