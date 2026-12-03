// ステップレール: 各ステップの決定論性・キャッシュ・実行状態・編集アクション・追加パレットを縦レールで統合。
import { useEffect, useRef, useState } from 'react';
import {
  ArrowDown, ArrowUp, ChevronRight, Copy, Eraser, Image as ImageIcon, Lock, Play, Plus, Sparkles, Trash2, Wand2,
} from 'lucide-react';
import { useI18n } from '../lib/i18n';
import type { Step, StepCacheInfo, StepResult } from '../lib/types';
import { SOURCE_COLOR, STATUS_COLOR, describeStep, fmtMs, keywordLabel, railColor, sourceLabel, stepClass } from '../lib/steps';
import { Pill, Spinner } from './ui';

export interface RailStep {
  index: number;
  step: Step;
  cached: boolean;
  cacheInfo?: StepCacheInfo;
  result?: StepResult;
  running: boolean;
}

const ADD_STEP_PRESETS: { label: string; kind: string; snippet: string }[] = [
  { label: 'open', kind: 'open', snippet: 'open: /' },
  { label: 'click', kind: 'click', snippet: 'click: { role: button, name: "" }' },
  { label: 'fill', kind: 'fill', snippet: 'fill: { label: "", value: "" }' },
  { label: 'act', kind: 'act', snippet: 'act: ' },
  { label: 'expect', kind: 'expect', snippet: 'expect: { role: heading, name: "" }' },
  { label: 'assert', kind: 'assert', snippet: 'assert: ' },
  { label: 'wait', kind: 'wait', snippet: 'wait: { text: "" }' },
];

export function StepRail({
  steps, activeIndex, artifactBase, onFocus, onRunTo, onHarden, onInline, onClearStepCache, onPreview,
  onAiEditStep, onMoveStep, onDuplicateStep, onDeleteStep, onAddStep, start,
}: {
  steps: RailStep[];
  activeIndex: number | null;
  artifactBase?: string;
  start?: string | null;
  onFocus: (index: number) => void;
  onRunTo: (index: number) => void;
  onHarden: (index: number, steps: Step[]) => void;
  onInline: (index: number) => void;
  onClearStepCache?: (key: string) => void;
  onPreview: (src: string, caption: string) => void;
  onAiEditStep?: (index: number) => void;
  onMoveStep?: (index: number, dir: -1 | 1) => void;
  onDuplicateStep?: (index: number) => void;
  onDeleteStep?: (index: number) => void;
  onAddStep?: (snippet: string) => void;
}) {
  const { t } = useI18n();
  const [adding, setAdding] = useState(false);

  return (
    <div className="py-2">
      <ol className="relative" aria-label={t('rail.aria')}>
        {start && (
          <li className="flex items-center gap-2 py-1 pr-3 pl-[32px] text-[11.5px] text-mute">
            start <span className="font-mono text-fg-2">{start}</span>
          </li>
        )}
        {steps.map((s, i) => (
          <RailItem key={i} s={s} active={activeIndex === i} first={i === 0} last={i === steps.length - 1}
            artifactBase={artifactBase} onFocus={onFocus} onRunTo={onRunTo} onHarden={onHarden}
            onInline={onInline} onClearStepCache={onClearStepCache} onPreview={onPreview}
            onAiEditStep={onAiEditStep} onMoveStep={onMoveStep} onDuplicateStep={onDuplicateStep} onDeleteStep={onDeleteStep} />
        ))}
      </ol>

      {onAddStep && (
        <div className="mt-2 px-3 pt-1">
          {adding ? (
            <div className="rounded-lg border border-line bg-ink-0/80 p-2">
              <div className="mb-1.5 flex items-center justify-between text-[11px] font-semibold text-fg-2">
                <span>{t('editor.addStep')}</span>
                <button type="button" onClick={() => setAdding(false)} className="text-mute hover:text-fg">{t('common.close')}</button>
              </div>
              <div className="flex flex-wrap gap-1">
                {ADD_STEP_PRESETS.map((p) => {
                  const color = p.kind === 'act' ? 'var(--color-ember)' : p.kind === 'assert' ? 'var(--color-orchid)' : p.kind === 'expect' || p.kind === 'wait' ? 'var(--color-steel)' : 'var(--color-fg-2)';
                  return (
                    <button key={p.label} type="button"
                      onClick={() => { onAddStep(p.snippet); setAdding(false); }}
                      className="rounded border border-line bg-ink-2 px-2 py-0.5 font-mono text-[11px] hover:border-line-strong hover:bg-ink-3"
                      style={{ color }}>
                      + {p.label}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            <button type="button" onClick={() => setAdding(true)}
              className="flex w-full items-center justify-center gap-1 rounded-md border border-dashed border-line py-1 text-[11.5px] text-mute transition-colors hover:border-line-strong hover:bg-ink-2/60 hover:text-fg-2">
              <Plus size={12} />{t('editor.addStep')}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function RailItem({
  s, active, first, last, artifactBase, onFocus, onRunTo, onHarden, onInline, onClearStepCache, onPreview,
  onAiEditStep, onMoveStep, onDuplicateStep, onDeleteStep,
}: {
  s: RailStep; active: boolean; first: boolean; last: boolean; artifactBase?: string;
  onFocus: (index: number) => void; onRunTo: (index: number) => void; onHarden: (index: number, steps: Step[]) => void;
  onInline: (index: number) => void; onClearStepCache?: (key: string) => void;
  onPreview: (src: string, caption: string) => void;
  onAiEditStep?: (index: number) => void; onMoveStep?: (index: number, dir: -1 | 1) => void;
  onDuplicateStep?: (index: number) => void; onDeleteStep?: (index: number) => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const liRef = useRef<HTMLLIElement>(null);

  useEffect(() => {
    if (active || s.running) {
      liRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }, [active, s.running]);

  const r = s.result;
  const cls = stepClass(s.step.kind);
  const isAi = cls === 'ai-act' || cls === 'ai-assert';
  const rail = railColor(s.step.kind, s.cached);
  const status = s.running ? 'running' : r?.status;
  const nodeColor = status && status !== 'pending' ? STATUS_COLOR[status] : rail;
  const shot = r?.screenshot && artifactBase ? `${artifactBase}/${r.screenshot}` : null;
  const resolvedSteps = (r?.resolved.length ? r.resolved : s.cacheInfo?.entry.steps) ?? [];
  const hasHarden = cls === 'ai-assert' && (r?.harden_suggestion.length ?? 0) > 0;
  const hasDetail = !!(r?.ai_reason || resolvedSteps.length > 0 || (cls === 'ai-act' && s.cached));
  const label = keywordLabel(s.step.kind);
  const showSourceBadge = r && r.status !== 'pending' && r.status !== 'skipped' && r.source !== 'deterministic';

  return (
    <li ref={liRef} className="group relative flex gap-0 pr-2">
      {/* レール */}
      <div className="relative flex w-[30px] shrink-0 justify-center">
        <div className={`absolute top-0 ${last ? 'h-[14px]' : 'bottom-0'} w-[3px] rounded-full ${s.running ? 'rail-running' : ''}`}
          style={s.running ? undefined : { background: rail, opacity: status === 'skipped' ? 0.3 : 0.85 }} />
        <div className={`relative z-10 mt-[9px] flex h-[10px] w-[10px] items-center justify-center rounded-full ring-[3px] ${active ? 'ring-steel/40' : 'ring-ink-1'}`}
          style={{ background: nodeColor }} />
      </div>

      <div className={`min-w-0 flex-1 rounded-md px-2 py-1.5 transition-colors ${
        status === 'failed'
          ? 'bg-fail-dim/45 ring-1 ring-fail/30'
          : active
            ? 'bg-ink-2 ring-1 ring-steel/40'
            : 'hover:bg-ink-2/70'
      }`}>
        <div className="flex items-start gap-1.5">
          <button type="button" className="min-w-0 flex-1 text-left" onClick={() => onFocus(s.index)} title={t('rail.focusLine')}>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="w-4 shrink-0 text-right font-mono text-[10.5px] text-mute">{s.index + 1}</span>
              <span className="shrink-0 text-[11px] font-semibold" style={{ color: isAi ? (cls === 'ai-act' ? (s.cached ? 'var(--color-tide)' : 'var(--color-ember)') : 'var(--color-orchid)') : cls === 'verify' ? 'var(--color-steel)' : 'var(--color-fg-2)' }}>
                {label}
              </span>
              {cls === 'ai-act' && (s.cached
                ? <Pill color="var(--color-tide)" title={t('rail.cachedHint')}><Lock size={9} />{t('rail.cachedBadge')}</Pill>
                : <Pill color="var(--color-ember)" title={t('rail.aiHint')}><Sparkles size={9} />AI</Pill>)}
              {showSourceBadge && (
                <Pill color={SOURCE_COLOR[r!.source]}>{sourceLabel(r!.source)}</Pill>
              )}
              {s.running && <Spinner size={11} className="text-ember" />}
            </div>
            <div className={`mt-0.5 pl-[22px] text-[12px] leading-snug break-words ${isAi ? 'text-fg' : 'text-fg-2'} ${status === 'skipped' ? 'opacity-50' : ''}`}>
              {describeStep(s.step)}
            </div>
          </button>

          <div className="flex shrink-0 items-center gap-1 pt-0.5">
            {r && r.duration_ms > 0 && <span className="font-mono text-[10px] text-mute group-hover:hidden">{fmtMs(r.duration_ms)}</span>}
            {shot && (
              <button type="button" title={t('rail.screenshot')} onClick={() => onPreview(shot, `${s.index + 1}. ${describeStep(s.step)}`)}
                className="overflow-hidden rounded border border-line hover:border-steel">
                <img src={shot} alt="" className="h-6 w-10 object-cover object-top" loading="lazy" />
              </button>
            )}
            <div className="hidden items-center gap-0.5 rounded bg-ink-2/95 group-hover:flex">
              <StepAction title={t('rail.runToHere')} onClick={() => onRunTo(s.index)} hover="hover:text-pass"><Play size={11} /></StepAction>
              {onAiEditStep && <StepAction title={t('rail.editWithAi')} onClick={() => onAiEditStep(s.index)} hover="hover:text-ember"><Sparkles size={11} /></StepAction>}
              {onMoveStep && !first && <StepAction title={t('rail.moveUp')} onClick={() => onMoveStep(s.index, -1)}><ArrowUp size={11} /></StepAction>}
              {onMoveStep && !last && <StepAction title={t('rail.moveDown')} onClick={() => onMoveStep(s.index, 1)}><ArrowDown size={11} /></StepAction>}
              {onDuplicateStep && <StepAction title={t('rail.duplicateStep')} onClick={() => onDuplicateStep(s.index)}><Copy size={11} /></StepAction>}
              {onDeleteStep && <StepAction title={t('rail.deleteStep')} onClick={() => onDeleteStep(s.index)} hover="hover:text-fail"><Trash2 size={11} /></StepAction>}
            </div>
          </div>
        </div>

        {r?.error && <div className="mt-1 ml-[22px] rounded bg-fail-dim/60 px-2 py-1 font-mono text-[11px] whitespace-pre-wrap text-[#ffb3b3]">{r.error}</div>}

        {/* Harden 提案がある場合は折りたたまずに目立つ CTA として直接提示する */}
        {hasHarden && (
          <div className="mt-1.5 ml-[22px] rounded-md border border-steel/35 bg-steel-dim/25 p-2">
            <div className="mb-1 flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-steel">{t('rail.hardenReady')}</span>
              <button type="button" onClick={() => onHarden(s.index, r!.harden_suggestion)}
                className="inline-flex items-center gap-1 rounded bg-steel px-2 py-0.5 text-[11px] font-semibold text-ink-0 hover:brightness-110">
                <Lock size={10} />{t('rail.hardenBtn')}
              </button>
            </div>
            <ul className="space-y-0.5">
              {r!.harden_suggestion.map((x, k) => (
                <li key={k} className="truncate font-mono text-[11px] text-fg-2">{keywordLabel(x.kind)} {describeStep(x)}</li>
              ))}
            </ul>
          </div>
        )}

        {hasDetail && (
          <div className="ml-[22px]">
            <button type="button" onClick={() => setOpen(!open)} className="mt-1 inline-flex items-center gap-1 text-[11px] text-mute hover:text-fg-2">
              <ChevronRight size={11} className={`transition-transform ${open ? 'rotate-90' : ''}`} />
              {cls === 'ai-act'
                ? (s.cacheInfo ? t('rail.cachedActions', { n: resolvedSteps.length, hits: s.cacheInfo.entry.hits }) : t('rail.aiResolved', { n: resolvedSteps.length }))
                : cls === 'ai-assert' ? t('rail.aiJudgment') : t('common.details')}
            </button>
            {open && (
              <div className="mt-1 space-y-1.5 border-l border-line pl-2.5">
                {r?.ai_reason && <p className="text-[11.5px] text-fg-2">{r.ai_reason}</p>}
                {resolvedSteps.length > 0 && (
                  <ul className="space-y-0.5">
                    {resolvedSteps.map((x, k) => (
                      <li key={k} className="flex gap-1.5 font-mono text-[11px] text-fg-2">
                        <span className="shrink-0 text-steel">{keywordLabel(x.kind)}</span>
                        <span className="truncate">{describeStep(x)}</span>
                      </li>
                    ))}
                  </ul>
                )}
                {cls === 'ai-act' && s.cached && (
                  <div className="flex flex-wrap items-center gap-3 pt-0.5">
                    <button type="button" onClick={() => onInline(s.index)} className="inline-flex items-center gap-1 text-[11px] text-tide hover:underline">
                      <Wand2 size={11} />{t('rail.inlineAction')}
                    </button>
                    {s.cacheInfo && onClearStepCache && (
                      <button type="button" onClick={() => onClearStepCache(s.cacheInfo!.key)} className="inline-flex items-center gap-1 text-[11px] text-mute hover:text-fail">
                        <Eraser size={11} />{t('rail.clearStepCache')}
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
        {!r && cls === 'ai-assert' && (
          <div className="mt-0.5 ml-[22px] flex items-center gap-1 text-[10.5px] text-mute"><ImageIcon size={10} />{t('rail.hardenHint')}</div>
        )}
      </div>
    </li>
  );
}

function StepAction({ title, onClick, hover = 'hover:text-fg', children }: { title: string; onClick: () => void; hover?: string; children: React.ReactNode }) {
  return (
    <button type="button" title={title} aria-label={title} onClick={(e) => { e.stopPropagation(); onClick(); }}
      className={`rounded p-1 text-mute hover:bg-ink-3 ${hover}`}>
      {children}
    </button>
  );
}
