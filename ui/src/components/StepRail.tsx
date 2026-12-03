// ステップレール: 各ステップの「決定論か AI か」と実行状態を縦のレールで見せる。
import { useState } from 'react';
import { ChevronRight, Image as ImageIcon, Lock, Play, Sparkles, Wand2 } from 'lucide-react';
import { useI18n } from '../lib/i18n';
import type { Step, StepResult } from '../lib/types';
import { SOURCE_COLOR, STATUS_COLOR, describeStep, fmtMs, keywordLabel, railColor, sourceLabel, stepClass } from '../lib/steps';
import { Pill, Spinner } from './ui';

export interface RailStep {
  index: number;
  step: Step;
  cached: boolean;
  result?: StepResult;
  running: boolean;
}

export function StepRail({
  steps, artifactBase, onFocus, onRunTo, onHarden, onInline, onPreview, start,
}: {
  steps: RailStep[];
  artifactBase?: string;
  start?: string | null;
  onFocus: (index: number) => void;
  onRunTo: (index: number) => void;
  onHarden: (index: number, steps: Step[]) => void;
  onInline: (index: number) => void;
  onPreview: (src: string, caption: string) => void;
}) {
  const { t } = useI18n();
  return (
    <ol className="relative py-2" aria-label={t('rail.aria')}>
      {start && (
        <li className="flex items-center gap-2 py-1 pr-3 pl-[34px] text-[12px] text-mute">
          start <span className="font-mono text-fg-2">{start}</span>
        </li>
      )}
      {steps.map((s, i) => (
        <RailItem key={i} s={s} last={i === steps.length - 1} artifactBase={artifactBase}
          onFocus={onFocus} onRunTo={onRunTo} onHarden={onHarden} onInline={onInline} onPreview={onPreview} />
      ))}
    </ol>
  );
}

function RailItem({ s, last, artifactBase, onFocus, onRunTo, onHarden, onInline, onPreview }: {
  s: RailStep; last: boolean; artifactBase?: string;
  onFocus: (index: number) => void; onRunTo: (index: number) => void; onHarden: (index: number, steps: Step[]) => void;
  onInline: (index: number) => void; onPreview: (src: string, caption: string) => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const r = s.result;
  const cls = stepClass(s.step.kind);
  const isAi = cls === 'ai-act' || cls === 'ai-assert';
  const rail = railColor(s.step.kind, s.cached);
  const status = s.running ? 'running' : r?.status;
  const nodeColor = status && status !== 'pending' ? STATUS_COLOR[status] : rail;
  const shot = r?.screenshot && artifactBase ? `${artifactBase}/${r.screenshot}` : null;
  const hasDetail = !!(r?.error || r?.ai_reason || (r?.resolved?.length ?? 0) > 0 || (r?.harden_suggestion?.length ?? 0) > 0);
  const label = keywordLabel(s.step.kind);

  return (
    <li className="group relative flex gap-0 pr-2">
      {/* レール: 上下のステップと繋がる縦線。色が決定論/AI を表す */}
      <div className="relative flex w-[34px] shrink-0 justify-center">
        <div className={`absolute top-0 ${last ? 'h-[14px]' : 'bottom-0'} w-[3px] rounded-full ${s.running ? 'rail-running' : ''}`}
          style={s.running ? undefined : { background: rail, opacity: status === 'skipped' ? 0.3 : 0.85 }} />
        <div className="relative z-10 mt-[9px] flex h-[11px] w-[11px] items-center justify-center rounded-full ring-[3px] ring-ink-1"
          style={{ background: nodeColor }} />
      </div>
      <div className={`min-w-0 flex-1 rounded-md px-2 py-1.5 transition-colors hover:bg-ink-2 ${status === 'failed' ? 'bg-fail-dim/40' : ''}`}>
        <div className="flex items-start gap-2">
          <button type="button" className="min-w-0 flex-1 text-left" onClick={() => onFocus(s.index)} title={t('rail.focusLine')}>
            <div className="flex items-center gap-1.5">
              <span className="w-5 shrink-0 text-right font-mono text-[11px] text-mute">{s.index + 1}</span>
              <span className="shrink-0 text-[11px] font-semibold" style={{ color: isAi ? (cls === 'ai-act' ? (s.cached ? 'var(--color-tide)' : 'var(--color-ember)') : 'var(--color-orchid)') : 'var(--color-fg-2)' }}>
                {label}
              </span>
              {cls === 'ai-act' && (s.cached
                ? <Pill color="var(--color-tide)" title={t('rail.cachedHint')}><Lock size={10} />{t('rail.cachedBadge')}</Pill>
                : <Pill color="var(--color-ember)" title={t('rail.aiHint')}><Sparkles size={10} />AI</Pill>)}
              {r && r.status !== 'pending' && r.status !== 'skipped' && (
                <Pill color={SOURCE_COLOR[r.source]}>{sourceLabel(r.source)}</Pill>
              )}
              {s.running && <Spinner size={11} className="text-ember" />}
            </div>
            <div className={`mt-0.5 pl-[26px] text-[12.5px] leading-snug ${isAi ? 'text-fg' : 'text-fg-2'} ${status === 'skipped' ? 'opacity-50' : ''}`}>
              {describeStep(s.step)}
            </div>
          </button>
          <div className="flex shrink-0 items-center gap-1 pt-0.5">
            {r && r.duration_ms > 0 && <span className="font-mono text-[10.5px] text-mute">{fmtMs(r.duration_ms)}</span>}
            {shot && (
              <button type="button" title={t('rail.screenshot')} onClick={() => onPreview(shot, `${s.index + 1}. ${describeStep(s.step)}`)}
                className="overflow-hidden rounded border border-line hover:border-steel">
                <img src={shot} alt="" className="h-7 w-11 object-cover object-top" loading="lazy" />
              </button>
            )}
            <button type="button" title={t('rail.runToHere')} onClick={() => onRunTo(s.index)}
              className="invisible rounded p-1 text-mute group-hover:visible hover:bg-ink-3 hover:text-steel">
              <Play size={12} />
            </button>
          </div>
        </div>

        {r?.error && <div className="mt-1 ml-[26px] rounded bg-fail-dim/60 px-2 py-1 font-mono text-[11.5px] whitespace-pre-wrap text-[#ffb3b3]">{r.error}</div>}

        {hasDetail && (
          <div className="ml-[26px]">
            <button type="button" onClick={() => setOpen(!open)} className="mt-1 inline-flex items-center gap-1 text-[11.5px] text-mute hover:text-fg-2">
              <ChevronRight size={12} className={`transition-transform ${open ? 'rotate-90' : ''}`} />
              {cls === 'ai-act' ? t('rail.aiResolved', { n: r?.resolved.length ?? 0 }) : cls === 'ai-assert' ? t('rail.aiJudgment') : t('common.details')}
            </button>
            {open && (
              <div className="mt-1 space-y-1.5 border-l border-line pl-2.5">
                {r?.ai_reason && <p className="text-[12px] text-fg-2">{r.ai_reason}</p>}
                {(r?.resolved.length ?? 0) > 0 && (
                  <ul className="space-y-0.5">
                    {r!.resolved.map((x, k) => (
                      <li key={k} className="flex gap-1.5 font-mono text-[11.5px] text-fg-2">
                        <span className="text-steel">{keywordLabel(x.kind)}</span>
                        <span className="truncate">{describeStep(x)}</span>
                      </li>
                    ))}
                  </ul>
                )}
                {cls === 'ai-act' && s.cached && (
                  <button type="button" onClick={() => onInline(s.index)} className="inline-flex items-center gap-1 text-[11.5px] text-tide hover:underline">
                    <Wand2 size={11} />{t('rail.inlineAction')}
                  </button>
                )}
                {cls === 'ai-assert' && (r?.harden_suggestion.length ?? 0) > 0 && (
                  <div className="rounded border border-line bg-ink-0/60 p-2">
                    <div className="mb-1 text-[11.5px] text-fg-2">{t('rail.hardenTitle')}</div>
                    <ul className="mb-1.5 space-y-0.5">
                      {r!.harden_suggestion.map((x, k) => (
                        <li key={k} className="font-mono text-[11.5px] text-steel">{describeStep(x)}</li>
                      ))}
                    </ul>
                    <button type="button" onClick={() => onHarden(s.index, r!.harden_suggestion)}
                      className="inline-flex items-center gap-1 rounded bg-steel-dim px-2 py-0.5 text-[11.5px] text-steel hover:brightness-125">
                      <Lock size={11} />{t('rail.hardenBtn')}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
        {!r && cls === 'ai-assert' && (
          <div className="mt-0.5 ml-[26px] flex items-center gap-1 text-[11px] text-mute"><ImageIcon size={11} />{t('rail.hardenHint')}</div>
        )}
      </div>
    </li>
  );
}
