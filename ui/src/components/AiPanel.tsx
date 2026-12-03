// Cursor 風 AI コンポーザー: コンテキストチップ・状況連動クイックアクション・ライブ経過タイマー・トリアージ差分直結。
import { useEffect, useRef, useState } from 'react';
import {
  Bug, CheckCircle2, CircleAlert, ClipboardCopy, FileCode2, FileSearch, GitCompare, Layers, Search, ShieldCheck,
  Sparkles, Square, Wand2, X,
} from 'lucide-react';
import { api } from '../lib/api';
import { currentText, openFlowAtStep, startJob } from '../lib/actions';
import { t as tr, useI18n } from '../lib/i18n';
import { getState, openTab, setState, toast, useStore } from '../lib/store';
import type { Job, ReviewResult, Triage } from '../lib/types';
import { fmtAgo, fmtMs } from '../lib/steps';
import { Button, IconButton, Pill, Spinner } from './ui';

type Mode = 'generate' | 'edit' | 'review';

export function AiPanel() {
  const { t, lang } = useI18n();
  const repo = useStore((s) => s.repo);
  const ws = useStore((s) => s.ws);
  const runs = useStore((s) => s.runs);
  const activeTab = useStore((s) => s.activeTab);
  const cursor = useStore((s) => s.editorCursor);
  const jobs = useStore((s) => s.jobs);
  const aiJob = useStore((s) => s.aiJob);
  const flowId = activeTab?.startsWith('flow:') ? activeTab.slice(5) : null;
  const flowEntry = useStore((s) => (flowId ? s.ws?.flows.find((f) => f.id === flowId) : undefined));
  const flowTitle = flowEntry?.flow?.title ?? null;

  const [mode, setMode] = useState<Mode>(flowId ? 'edit' : 'generate');
  const [text, setText] = useState('');
  const [autoReview, setAutoReview] = useState(true);
  const prevFlowRef = useRef<string | null>(flowId);

  const repoJobs = jobs.filter((j) => j.repo === repo && j.kind !== 'run' && j.kind !== 'batch');
  const focused = jobs.find((j) => j.id === aiJob) ?? repoJobs[0];

  // フロータブ切替時に空入力ならコンテキストに合うモードへ自動切替
  useEffect(() => {
    if (!flowId && mode !== 'generate') {
      setMode('generate');
    } else if (flowId && prevFlowRef.current !== flowId && !text.trim()) {
      setMode('edit');
    }
    prevFlowRef.current = flowId;
  }, [flowId, mode, text]);

  const activeSel = cursor && cursor.flowId === flowId && cursor.selectionText ? cursor : null;
  const latestFlowRun = flowId ? runs.find((r) => r.flow_id === flowId) : undefined;
  const lastFailed = latestFlowRun?.status === 'failed' || latestFlowRun?.status === 'error';
  const diagCount = flowEntry?.health?.diagnostics.length ?? 0;
  const assertCount = flowEntry?.health?.assert_steps ?? 0;
  const uncoveredHigh = (ws?.profile?.journeys ?? []).filter((j) => !j.covered_by && j.priority === 'high').slice(0, 2);

  const runEdit = async (instruction: string) => {
    if (!repo || !flowId || !instruction.trim()) return;
    await startJob(api.edit({
      repo,
      id: flowId,
      text: currentText(flowId),
      instruction: instruction.trim(),
      selection: activeSel?.selectionText || undefined,
    }));
  };

  const submit = async () => {
    if (!repo) return;
    if (mode === 'review' && flowId) {
      await startJob(api.review({ repo, id: flowId, text: currentText(flowId) }));
      return;
    }
    if (!text.trim()) return;
    if (mode === 'edit' && flowId) await runEdit(text);
    else await startJob(api.generate({ repo, request: text, review: autoReview }));
    setText('');
  };

  const modes: { id: Mode; label: string; icon: React.ReactNode; disabled?: boolean }[] = [
    { id: 'generate', label: t('ai.mode.generate'), icon: <Sparkles size={12} /> },
    { id: 'edit', label: t('ai.mode.edit'), icon: <Wand2 size={12} />, disabled: !flowId },
    { id: 'review', label: t('ai.mode.review'), icon: <ShieldCheck size={12} />, disabled: !flowId },
  ];

  // モードと現在状態に応じたワンクリック候補
  const quickChips: { label: string; run: () => void; accent?: boolean }[] = [];
  if (mode === 'edit' && flowId) {
    if (lastFailed) {
      quickChips.push({
        label: t('ai.quick.fixFailure'),
        accent: true,
        run: () => runEdit(lang === 'ja' ? '直近の実行の失敗原因を確認して、このフローを修正してください' : 'Inspect the latest run failure and fix this flow'),
      });
    }
    if (diagCount > 0) {
      quickChips.push({
        label: t('ai.quick.fixLint', { n: diagCount }),
        run: () => runEdit(
          lang === 'ja'
            ? `このフローの静的診断をすべて修正してください: ${(flowEntry?.health?.diagnostics ?? []).map((d) => `${d.code} ${d.message}`).join(' / ')}`
            : `Fix all lint diagnostics in this flow: ${(flowEntry?.health?.diagnostics ?? []).map((d) => `${d.code} ${d.message}`).join(' / ')}`,
        ),
      });
    }
    if (assertCount > 0) {
      quickChips.push({
        label: t('ai.quick.harden'),
        run: () => runEdit(lang === 'ja' ? '自然言語の assert を決定論的な expect ステップに置き換えてください' : 'Replace natural-language assert steps with deterministic expect steps'),
      });
    }
    quickChips.push({
      label: t('ai.quick.addEdge'),
      run: () => setText(lang === 'ja' ? '異常系・バリデーションエラーの確認ステップを追加する' : 'Add error handling and validation edge cases'),
    });
  } else if (mode === 'generate' && repo) {
    for (const j of uncoveredHigh) {
      quickChips.push({
        label: t('ai.quick.genJourney', { title: j.title.length > 22 ? `${j.title.slice(0, 22)}…` : j.title }),
        accent: true,
        run: () => startJob(api.generate({ repo, journey_id: j.id, review: autoReview })),
      });
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-ink-1">
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-line px-3">
        <span className="flex items-center gap-1.5 text-[12px] font-semibold text-fg-2"><Sparkles size={13} className="text-ember" />AI Composer</span>
        <IconButton icon={<X size={14} />} title={t('ai.close')} onClick={() => setState({ aiPanel: false })} />
      </div>

      {/* コンポーザー */}
      <div className="shrink-0 border-b border-line p-3">
        <div className="mb-2 grid grid-cols-3 gap-1 rounded-lg border border-line bg-ink-0 p-0.5" role="tablist">
          {modes.map((m) => (
            <button key={m.id} type="button" role="tab" aria-selected={mode === m.id} disabled={m.disabled} onClick={() => setMode(m.id)}
              className={`inline-flex items-center justify-center gap-1 rounded-md px-2 py-1 text-[11.5px] font-medium whitespace-nowrap transition-colors ${mode === m.id ? 'bg-ink-3 text-fg shadow-sm' : 'text-mute hover:text-fg-2'}`}>
              {m.icon}{m.label}
            </button>
          ))}
        </div>

        {/* コンテキストチップ（Cursor の @context 表現） */}
        <div className="mb-2 flex flex-wrap items-center gap-1 text-[10.5px]">
          {flowId && (
            <span className="inline-flex items-center gap-1 rounded border border-line bg-ink-0 px-1.5 py-0.5 font-mono text-steel">
              <FileCode2 size={10} />{flowId}.yaml
            </span>
          )}
          {activeSel?.selectionLines && (
            <span className="inline-flex items-center gap-1 rounded border border-ember/40 bg-ember-dim/40 px-1.5 py-0.5 font-mono text-ember">
              {t('ai.ctx.selection', { from: activeSel.selectionLines[0], to: activeSel.selectionLines[1] })}
            </span>
          )}
          {lastFailed && (
            <span className="inline-flex items-center gap-1 rounded border border-fail/40 bg-fail-dim/40 px-1.5 py-0.5 text-[#ffb3b3]">
              <CircleAlert size={10} />{t('ai.ctx.lastFailed')}
            </span>
          )}
          {ws?.profile && (
            <span className="inline-flex items-center gap-1 rounded border border-line bg-ink-0 px-1.5 py-0.5 text-mute">
              <Layers size={10} />{t('ai.ctx.profile', { n: ws.profile.screens.length })}
            </span>
          )}
        </div>

        {mode === 'review' ? (
          <div className="rounded-lg border border-line bg-ink-0 p-3 text-[12px] text-fg-2">
            {t('ai.reviewDesc', { name: flowTitle ?? flowId ?? '' })}
            <div className="mt-2"><Button variant="primary" icon={<ShieldCheck size={13} />} onClick={submit}>{t('ai.startReview')}</Button></div>
          </div>
        ) : (
          <>
            <div className="rounded-lg border border-line bg-ink-0 focus-within:border-line-strong">
              <textarea value={text} onChange={(e) => setText(e.target.value)} rows={3}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) submit();
                }}
                placeholder={mode === 'edit' ? t('ai.editPlaceholder', { name: flowTitle ?? flowId ?? '' }) : t('ai.genPlaceholder')}
                className="block w-full resize-none bg-transparent px-3 py-2 text-[12.5px] outline-none placeholder:text-mute" />
              <div className="flex items-center justify-between border-t border-line px-2 py-1.5">
                {mode === 'generate' ? (
                  <label className="flex items-center gap-1.5 text-[11px] text-mute">
                    <input type="checkbox" checked={autoReview} onChange={(e) => setAutoReview(e.target.checked)} className="accent-[var(--color-steel)]" />
                    {t('ai.autoReview')}
                  </label>
                ) : <span className="text-[10.5px] text-mute">⌘↵</span>}
                <Button variant="ember" size="sm" icon={<Sparkles size={12} />} onClick={submit} disabled={!text.trim() || !repo}>{mode === 'edit' ? t('ai.submitEdit') : t('ai.submitGen')}</Button>
              </div>
            </div>
            {quickChips.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1">
                {quickChips.slice(0, 4).map((q) => (
                  <button key={q.label} type="button" onClick={q.run}
                    className={`rounded-full border px-2 py-0.5 text-[10.5px] transition-colors ${q.accent ? 'border-ember/40 bg-ember-dim/30 text-ember hover:bg-ember-dim/60' : 'border-line bg-ink-0/60 text-mute hover:border-line-strong hover:text-fg-2'}`}>
                    {q.label}
                  </button>
                ))}
              </div>
            )}
          </>
        )}
      </div>

      {/* 経過と結果 */}
      <div className="min-h-0 flex-1 overflow-auto">
        {focused ? <JobView job={focused} /> : (
          <div className="p-6 text-center text-[12px] leading-relaxed text-mute">
            {t('ai.emptyBodyPrefix')}<span className="font-mono text-fg-2">claude -p</span>{t('ai.emptyBodySuffix')}
          </div>
        )}
      </div>

      {repoJobs.length > 1 && (
        <div className="max-h-40 shrink-0 overflow-auto border-t border-line py-1">
          <div className="px-3 py-0.5 text-[10px] font-semibold tracking-wider text-mute uppercase">{t('ai.recentJobs', { n: repoJobs.length })}</div>
          {repoJobs.slice(0, 12).map((j) => (
            <button key={j.id} type="button" onClick={() => setState({ aiJob: j.id })}
              className={`flex w-full items-center gap-2 px-3 py-1 text-left text-[12px] hover:bg-ink-2 ${focused?.id === j.id ? 'bg-ink-2' : ''}`}>
              <JobIcon job={j} />
              <span className="min-w-0 flex-1 truncate text-fg-2">{j.title}</span>
              <span className="shrink-0 text-[11px] text-mute">{fmtAgo(j.started_at)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function JobIcon({ job }: { job: Job }) {
  if (job.status === 'running') return <Spinner size={12} className="shrink-0 text-ember" />;
  if (job.status === 'succeeded') return <CheckCircle2 size={12} className="shrink-0 text-pass" />;
  if (job.status === 'cancelled') return <Square size={11} className="shrink-0 text-mute" />;
  return <CircleAlert size={12} className="shrink-0 text-fail" />;
}

function JobView({ job }: { job: Job }) {
  const { t } = useI18n();
  const logRef = useRef<HTMLDivElement>(null);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (job.status !== 'running') return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [job.status]);
  useEffect(() => {
    if (job.status === 'running') logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
  }, [job.logs.length, job.status]);

  const elapsed = Math.max(0, (job.finished_at ? new Date(job.finished_at).getTime() : now) - new Date(job.started_at).getTime());
  const statusText = job.status === 'running' ? t('status.running') : job.status === 'succeeded' ? t('status.succeeded') : job.status === 'cancelled' ? t('status.cancelled') : t('status.failed');
  return (
    <div className="p-3">
      <div className="mb-2 flex items-start gap-2">
        <span className="mt-0.5"><JobIcon job={job} /></span>
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-semibold">{job.title}</div>
          <div className="text-[11px] text-mute">
            {statusText} · {fmtMs(elapsed)}
            {job.cost_usd ? ` · $${job.cost_usd.toFixed(3)}` : ''}
          </div>
        </div>
        {job.status === 'running' && <Button size="sm" variant="ghost" onClick={() => api.cancelJob(job.id)}>{t('common.stop')}</Button>}
      </div>

      {job.error && <div className="mb-2 rounded-md bg-fail-dim/60 p-2 text-[12px] whitespace-pre-wrap text-[#ffb3b3]">{job.error}</div>}
      {job.status === 'succeeded' && job.result && <JobResult job={job} />}

      <div ref={logRef} className={`mt-2 space-y-0.5 overflow-auto rounded-md border border-line bg-ink-0 p-2 ${job.status === 'running' ? 'max-h-[48vh]' : 'max-h-56'}`}>
        {job.logs.length === 0 && <div className="text-[11.5px] text-mute">{t('common.waiting')}</div>}
        {job.logs.map((l, i) => (
          <div key={i} className="flex gap-1.5 text-[11.5px] leading-snug">
            {l.level === 'tool' ? <FileSearch size={11} className="mt-[3px] shrink-0 text-steel" /> : l.level === 'ai' ? <Sparkles size={11} className="mt-[3px] shrink-0 text-ember" /> : l.level === 'error' || l.level === 'warn' ? <CircleAlert size={11} className="mt-[3px] shrink-0 text-fail" /> : <span className="mt-[7px] h-1 w-1 shrink-0 rounded-full bg-mute" />}
            <span className={`min-w-0 break-words ${l.level === 'tool' ? 'font-mono text-fg-2' : l.level === 'ai' ? 'text-fg' : 'text-mute'}`}>{l.message}</span>
          </div>
        ))}
        {job.status === 'running' && <div className="pt-1"><Spinner size={11} className="text-mute" /></div>}
      </div>
    </div>
  );
}

function openDiffFor(job: Job) {
  const r = job.result ?? {};
  const s = getState();
  if (job.kind === 'generate' && r.plan) {
    setState({ diff: { title: tr('action.newFlowTitle', { id: r.flow.id }), summary: r.flow.summary, flowId: r.flow.id, before: '', after: r.flow.yaml, plan: r.plan, openAfter: r.flow.id } });
  } else if (job.kind === 'edit') {
    setState({ diff: { title: tr('action.aiEditTitle', { id: r.flow.id }), summary: r.flow.summary, flowId: r.flow.id, before: s.drafts[r.flow.id] ?? r.base_text, after: r.flow.yaml } });
  } else if (job.kind === 'review' && r.review?.revised_yaml) {
    const id = job.flow_id!;
    setState({ diff: { title: tr('ai.reviewDiffTitle', { id }), summary: r.review.summary, flowId: id, before: currentText(id), after: r.review.revised_yaml, notes: r.review.findings.map((f: any) => `[${f.severity}] ${f.title}`) } });
  } else if (job.kind === 'triage' && r.triage?.fixed_flow) {
    const id = job.flow_id!;
    setState({ diff: { title: tr('ai.triageDiffTitle', { id }), summary: r.triage.summary, flowId: id, before: currentText(id), after: r.triage.fixed_flow } });
  }
}

function JobResult({ job }: { job: Job }) {
  const { t } = useI18n();
  const r = job.result;
  switch (job.kind) {
    case 'analyze': {
      const p = r.profile;
      return (
        <div className="rounded-lg border border-line bg-ink-2 p-3 text-[12.5px]">
          <p className="text-fg-2">{p.summary}</p>
          <div className="mt-2 flex gap-3 text-[12px]">
            <span>{t('ai.screens')} <b>{p.screens.length}</b></span>
            <span>{t('ai.journeys')} <b>{p.journeys.length}</b></span>
            <span>{p.framework}</span>
          </div>
          <Button className="mt-2" size="sm" variant="subtle" onClick={() => setState({ activity: 'coverage', sidebar: true })}>{t('ai.openCoverage')}</Button>
        </div>
      );
    }
    case 'generate':
    case 'edit':
      return (
        <div className="rounded-lg border border-line bg-ink-2 p-3 text-[12.5px]">
          <p className="text-fg-2">{r.flow.summary}</p>
          {r.review?.score !== undefined && <p className="mt-1 text-[12px] text-mute">{t('ai.reviewApplied', { score: r.review.score, count: r.review.findings.length })}</p>}
          {(r.flow.assumptions ?? []).length > 0 && (
            <ul className="mt-1.5 list-disc pl-4 text-[12px] text-mute">{r.flow.assumptions.map((a: string, i: number) => <li key={i}>{a}</li>)}</ul>
          )}
          <Button className="mt-2" size="sm" variant="primary" icon={<GitCompare size={12} />} onClick={() => openDiffFor(job)}>{t('ai.reviewAndApply')}</Button>
        </div>
      );
    case 'review':
      return <ReviewView review={r.review} job={job} />;
    case 'triage':
      return <TriageView triage={r.triage} job={job} flowId={job.flow_id ?? undefined} />;
    default:
      return null;
  }
}

function ReviewView({ review, job }: { review: ReviewResult; job: Job }) {
  const { t } = useI18n();
  const color = review.score >= 85 ? 'var(--color-pass)' : review.score >= 60 ? 'var(--color-ember)' : 'var(--color-fail)';
  const sevColor: Record<string, string> = { blocker: 'var(--color-fail)', should: 'var(--color-ember)', nit: 'var(--color-mute)' };
  const sevLabel: Record<string, string> = { blocker: t('ai.sev.blocker'), should: t('ai.sev.should'), nit: t('ai.sev.nit') };
  return (
    <div className="rounded-lg border border-line bg-ink-2 p-3">
      <div className="flex items-center gap-3">
        <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full font-mono text-[15px] font-bold" style={{ color, boxShadow: `inset 0 0 0 3px ${color}` }}>{review.score}</div>
        <p className="text-[12.5px] text-fg-2">{review.summary}</p>
      </div>
      <ul className="mt-3 space-y-2">
        {review.findings.map((f, i) => (
          <li key={i} className="text-[12px]">
            <div className="flex items-center gap-1.5">
              <Pill color={sevColor[f.severity] ?? 'var(--color-mute)'}>{sevLabel[f.severity] ?? f.severity}</Pill>
              {f.step && job.flow_id && (
                <button type="button" className="font-mono text-[11px] text-steel hover:underline" onClick={() => openFlowAtStep(job.flow_id!, f.step! - 1)}>
                  {t('ai.stepNumber', { n: f.step })}
                </button>
              )}
              <span className="font-semibold">{f.title}</span>
            </div>
            <p className="mt-0.5 pl-1 text-fg-2">{f.detail}</p>
          </li>
        ))}
        {review.findings.length === 0 && <li className="text-[12px] text-pass">{t('ai.noFindings')}</li>}
      </ul>
      {review.revised_yaml && <Button className="mt-3" size="sm" variant="primary" icon={<GitCompare size={12} />} onClick={() => openDiffFor(job)}>{t('ai.reviewDiffBtn')}</Button>}
    </div>
  );
}

export function TriageView({ triage, job, flowId }: { triage: Triage; job?: Job; flowId?: string }) {
  const { t } = useI18n();
  const verdicts: Record<string, { label: string; color: string; hint: string }> = {
    test_bug: { label: t('ai.verdict.test_bug'), color: 'var(--color-steel)', hint: t('ai.verdict.test_bug.hint') },
    app_bug: { label: t('ai.verdict.app_bug'), color: 'var(--color-fail)', hint: t('ai.verdict.app_bug.hint') },
    flaky: { label: t('ai.verdict.flaky'), color: 'var(--color-ember)', hint: t('ai.verdict.flaky.hint') },
    environment: { label: t('ai.verdict.environment'), color: 'var(--color-mute)', hint: t('ai.verdict.environment.hint') },
  };
  const v = verdicts[triage.verdict] ?? { label: triage.verdict, color: 'var(--color-mute)', hint: '' };
  const conf = triage.confidence === 'high' ? t('priority.high') : triage.confidence === 'medium' ? t('priority.medium') : t('priority.low');
  const resolvedFlowId = flowId ?? job?.flow_id ?? undefined;

  const openFixDiff = () => {
    if (job) {
      openDiffFor(job);
      return;
    }
    if (resolvedFlowId && triage.fixed_flow) {
      setState({
        diff: {
          title: t('ai.triageDiffTitle', { id: resolvedFlowId }),
          summary: triage.summary,
          flowId: resolvedFlowId,
          before: currentText(resolvedFlowId),
          after: triage.fixed_flow,
        },
      });
      return;
    }
    toast(t('ai.openDiffFromAiPanel'));
  };

  return (
    <div className="rounded-lg border bg-ink-2 p-3" style={{ borderColor: `color-mix(in srgb, ${v.color} 40%, transparent)` }}>
      <div className="flex flex-wrap items-center gap-2">
        {triage.verdict === 'app_bug' ? <Bug size={15} style={{ color: v.color }} /> : <Search size={15} style={{ color: v.color }} />}
        <span className="text-[13px] font-semibold" style={{ color: v.color }}>{v.label}</span>
        <span className="text-[11px] text-mute">{t('ai.confidence', { level: conf })} · {v.hint}</span>
      </div>
      <p className="mt-1.5 text-[12.5px] text-fg">{triage.summary}</p>
      {triage.evidence.length > 0 && (
        <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-[12px] text-fg-2">{triage.evidence.map((e, i) => <li key={i}>{e}</li>)}</ul>
      )}
      <div className="mt-2.5 flex flex-wrap gap-2">
        {triage.fixed_flow && <Button size="sm" variant="primary" icon={<GitCompare size={12} />} onClick={openFixDiff}>{t('ai.reviewFixDiff')}</Button>}
        {triage.bug_report && (
          <Button size="sm" variant="subtle" icon={<ClipboardCopy size={12} />} onClick={() => navigator.clipboard.writeText(triage.bug_report!).then(() => toast(t('ai.bugReportCopied'), 'success'))}>{t('ai.copyBugReport')}</Button>
        )}
        {job?.result?.run_id && <Button size="sm" variant="ghost" onClick={() => openTab('run', job.result.run_id, t('tab.run', { id: job.flow_id ?? '' }))}>{t('ai.runReport')}</Button>}
      </div>
      {triage.bug_report && (
        <details className="mt-2 text-[12px]">
          <summary className="cursor-pointer text-mute">{t('ai.bugReportDraft')}</summary>
          <pre className="mt-1 max-h-64 overflow-auto rounded bg-ink-0 p-2 font-mono text-[11.5px] whitespace-pre-wrap text-fg-2">{triage.bug_report}</pre>
        </details>
      )}
    </div>
  );
}
