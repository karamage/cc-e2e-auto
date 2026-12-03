// フローのエディタ画面: ツールバー・YAML エディタ・インライン AI 編集（⌘K）・Quick Fix 問題一覧・
// ライブ画面プレビュー付きステップレール。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, CircleAlert, Columns2, Copy, Database,
  Eraser, Eye, FileCode2, Info, Lock, Maximize2, Monitor, Pencil, Play, Save, ShieldCheck, Sparkles, Square,
  Trash2, Wand2, WrapText, X,
} from 'lucide-react';
import { api } from '../lib/api';
import {
  currentText, deleteFlow, duplicateFlow, openInlineEdit, refreshWorkspace, renameFlow, runFlow, saveFlow, startJob,
} from '../lib/actions';
import { useI18n } from '../lib/i18n';
import { openTab, setState, toast, useStore } from '../lib/store';
import type { Diagnostic, FlowEntry, RunReport, Step, StepResult } from '../lib/types';
import { STATUS_COLOR, describeStep, fmtAgo, fmtMs, railColor } from '../lib/steps';
import { deleteStep, duplicateStep, extractStepBlock, insertStepAt, moveStep, stepIndexForLine } from '../lib/yamlOps';
import { Button, DeterminismBar, IconButton, Kbd, Spinner } from './ui';
import { StepRail, type RailStep } from './StepRail';
import { YamlEditor, type CompletionHints, type CursorInfo, type LineDiag, type LineMarker, type YamlEditorHandle } from './YamlEditor';

const PROMPT_HISTORY_KEY = 'cc-e2e-inline-history';
function loadPromptHistory(): string[] {
  try {
    const raw = localStorage.getItem(PROMPT_HISTORY_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}
function pushPromptHistory(prompt: string) {
  try {
    const prev = loadPromptHistory().filter((p) => p !== prompt);
    localStorage.setItem(PROMPT_HISTORY_KEY, JSON.stringify([prompt, ...prev].slice(0, 20)));
  } catch { /* ignore */ }
}

export function FlowEditor({ flowId }: { flowId: string }) {
  const { lang, t } = useI18n();
  const repo = useStore((s) => s.repo)!;
  const ws = useStore((s) => s.ws);
  const scan = useStore((s) => s.scan);
  const secretsList = useStore((s) => s.secretsList);
  const entry = useStore((s) => s.ws?.flows.find((f) => f.id === flowId));
  const draft = useStore((s) => s.drafts[flowId]);
  const liveRunId = useStore((s) => s.latestRunByFlow[flowId]);
  const live = useStore((s) => (liveRunId ? s.live[liveRunId] : undefined));
  const jobs = useStore((s) => s.jobs);
  const focusStep = useStore((s) => s.focusStep);
  const inlineOpen = useStore((s) => s.inlineEdit);
  const stepRailOpen = useStore((s) => s.stepRailOpen);
  const railWidth = useStore((s) => s.railWidth);
  const wordWrap = useStore((s) => s.wordWrap);
  const text = draft ?? entry?.text ?? '';
  const dirty = draft !== undefined && draft !== entry?.text;

  const [analysis, setAnalysis] = useState<FlowEntry | null>(entry ?? null);
  const [report, setReport] = useState<RunReport | null>(null);
  const [preview, setPreview] = useState<{ src: string; caption: string } | null>(null);
  const [focusLine, setFocusLine] = useState<{ line: number; nonce: number } | null>(null);
  const [activeStepIdx, setActiveStepIdx] = useState<number | null>(null);
  const [showProblems, setShowProblems] = useState(true);
  const [showViewport, setShowViewport] = useState(true);
  const [menu, setMenu] = useState(false);
  const editorHandle = useRef<YamlEditorHandle>({ view: null });

  const missingEnv = useMemo(
    () => secretsList.filter((x) => x.used_by.includes(flowId) && !x.stored && !x.in_env).map((x) => x.name),
    [secretsList, flowId],
  );

  // 入力中のライブ診断
  useEffect(() => {
    const timer = setTimeout(() => {
      api.lint(repo, flowId, text).then(setAnalysis).catch(() => {});
    }, 180);
    return () => clearTimeout(timer);
  }, [repo, flowId, text, entry?.cached_entries, lang]);

  // 直近の実行レポート
  const loadReport = useCallback(
    () => api.runs(repo, flowId).then((list) => (list[0] ? api.report(repo, list[0].id).then(setReport) : setReport(null))).catch(() => {}),
    [repo, flowId],
  );
  useEffect(() => {
    loadReport();
  }, [loadReport]);
  useEffect(() => {
    if (live && live.status !== 'running' && live.status !== 'queued') loadReport();
  }, [live, loadReport]);

  useEffect(() => {
    if (focusStep && focusStep.flowId === flowId) {
      const line = analysis?.flow?.steps[focusStep.index]?.line;
      if (line) setFocusLine({ line, nonce: focusStep.nonce });
      setActiveStepIdx(focusStep.index);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusStep]);

  const flow = analysis?.flow ?? null;
  const health = analysis?.health ?? null;
  const running = !!live && (live.status === 'running' || live.status === 'queued');
  const busyAi = jobs.some((j) => j.status === 'running' && j.flow_id === flowId && j.kind !== 'run');

  const completionHints: CompletionHints = useMemo(() => {
    const routeSet = new Set<string>(['/']);
    for (const sc of ws?.profile?.screens ?? []) if (sc.path) routeSet.add(sc.path);
    for (const r of scan?.routes ?? []) if (r.path) routeSet.add(r.path);
    return {
      routes: [...routeSet].sort(),
      vars: Object.keys(flow?.vars ?? {}),
      secrets: secretsList.map((s) => s.name),
    };
  }, [ws?.profile?.screens, scan?.routes, flow?.vars, secretsList]);

  // ステップ結果: 実行中ならライブ、それ以外は直近のレポート
  const results: Record<number, StepResult> = useMemo(() => {
    if (live && (running || Object.keys(live.steps).length > 0) && live.runId !== report?.id) return live.steps;
    if (report && report.flow_text.trim() === text.trim()) return Object.fromEntries(report.steps.map((s) => [s.index, s]));
    if (report) {
      const out: Record<number, StepResult> = {};
      flow?.steps.forEach((st, i) => {
        const r = report.steps[i];
        if (r && r.keyword === (st.kind === 'dbl_click' ? 'dblclick' : st.kind)) out[i] = { ...r };
      });
      return out;
    }
    return {};
  }, [live, running, report, text, flow]);
  const stale = !!report && report.flow_text.trim() !== text.trim() && !running;
  const artifactBase = live && live.runId !== report?.id && live.artifactBase ? live.artifactBase : report?.artifact_base;

  const cachedSet = useMemo(() => new Set(analysis?.cached_steps ?? []), [analysis?.cached_steps]);
  const cachedDetails = analysis?.cached_step_details ?? {};
  const railSteps: RailStep[] = useMemo(
    () => (flow?.steps ?? []).map((step, index) => ({
      index,
      step,
      cached: cachedSet.has(index),
      cacheInfo: cachedDetails[String(index)],
      result: results[index],
      running: running && live?.current === index,
    })),
    [flow?.steps, cachedSet, cachedDetails, results, running, live?.current],
  );

  // 診断リスト（Quick Fix 情報を保持）
  const richDiags = useMemo(() => {
    const out: { line: number; severity: 'error' | 'warning' | 'info'; message: string; diag?: Diagnostic }[] = [];
    if (analysis?.parse_error) {
      out.push({ line: analysis.parse_error.line ?? 1, severity: 'error', message: analysis.parse_error.message });
    }
    for (const d of health?.diagnostics ?? []) {
      out.push({ line: d.line ?? 1, severity: d.severity, message: `${d.code}: ${d.message}`, diag: d });
    }
    return out;
  }, [analysis, health]);

  const cmDiags: LineDiag[] = useMemo(
    () => richDiags.map((d) => ({ line: d.line, severity: d.severity, message: d.message })),
    [richDiags],
  );

  const markers: LineMarker[] = railSteps.filter((r) => r.step.line).map((r) => {
    const st = r.running ? 'running' : r.result?.status;
    return {
      line: r.step.line!,
      color: st && st !== 'pending' ? STATUS_COLOR[st] : railColor(r.step.kind, r.cached),
      running: r.running,
      stepIndex: r.index,
      title: st ? `${r.index + 1}: ${st}` : `${r.index + 1}`,
    };
  });
  const lineClasses = railSteps.flatMap((r) => {
    if (!r.step.line) return [];
    if (r.running) return [{ line: r.step.line, cls: 'cm-line-running' }];
    if (r.result?.status === 'failed' && !stale) return [{ line: r.step.line, cls: 'cm-line-failed' }];
    return [];
  });

  const onChange = useCallback((v: string) => {
    setState((s) => ({ drafts: { ...s.drafts, [flowId]: v } }));
  }, [flowId]);

  const onCursorChange = useCallback((info: CursorInfo) => {
    const stepIndex = flow ? stepIndexForLine(text, flow.steps, info.line) : null;
    setActiveStepIdx(stepIndex);
    setState({
      editorCursor: {
        flowId,
        line: info.line,
        col: info.col,
        stepIndex,
        selectionText: info.selectionText,
        selectionLines: info.selectionLines,
      },
    });
  }, [flowId, flow, text]);

  const doSave = () => saveFlow(flowId).then(() => toast(t('common.saved'), 'success'));
  const doRun = (opts: Parameters<typeof runFlow>[1] = {}) => runFlow(flowId, opts);
  const selection = () => {
    const v = editorHandle.current.view;
    if (!v) return '';
    const r = v.state.selection.main;
    return r.empty ? '' : v.state.sliceDoc(r.from, r.to);
  };
  const doReview = () => startJob(api.review({ repo, id: flowId, text: currentText(flowId) }));

  const onHarden = async (index: number, steps: Step[]) => {
    try {
      const r = await api.harden(repo, flowId, text, index, steps);
      setState({ diff: { title: t('editor.hardenTitle', { n: index + 1 }), summary: t('editor.hardenSummary'), flowId, before: text, after: r.yaml } });
    } catch (e) {
      toast(String((e as Error).message), 'error');
    }
  };
  const onInline = async (index: number) => {
    try {
      const r = await api.inlineAct(repo, flowId, text, index);
      setState({ diff: { title: t('editor.inlineTitle', { n: index + 1 }), summary: t('editor.inlineSummary'), flowId, before: text, after: r.yaml } });
    } catch (e) {
      toast(String((e as Error).message), 'error');
    }
  };
  const onClearStepCache = async (key: string) => {
    try {
      await api.clearCache(repo, flowId, key);
      await refreshWorkspace();
      toast(t('editor.menu.cacheCleared'), 'info');
    } catch (e) {
      toast(String((e as Error).message), 'error');
    }
  };

  // ステップ単位の操作
  const onAiEditStep = (index: number) => {
    const block = flow ? extractStepBlock(text, flow.steps, index) : null;
    openInlineEdit({
      scopeLabel: t('editor.inline.scopeStep', { n: index + 1 }),
      selection: block ?? undefined,
    });
  };
  const onMoveStep = (index: number, dir: -1 | 1) => {
    if (!flow) return;
    const next = moveStep(text, flow.steps, index, dir);
    if (next) {
      onChange(next);
      setActiveStepIdx(index + dir);
    }
  };
  const onDuplicateStep = (index: number) => {
    if (!flow) return;
    const next = duplicateStep(text, flow.steps, index);
    if (next) onChange(next);
  };
  const onDeleteStep = (index: number) => {
    if (!flow) return;
    const next = deleteStep(text, flow.steps, index);
    if (next) onChange(next);
  };
  const onAddStep = (snippet: string) => {
    const res = insertStepAt(text, flow?.steps ?? [], activeStepIdx, snippet);
    onChange(res.text);
    setFocusLine({ line: res.insertedLine, nonce: Date.now() });
  };

  // Quick Fix ハンドラ
  const runQuickFix = (d: Diagnostic) => {
    const stepIdx = d.step;
    if (d.fix === 'add_open') {
      const res = insertStepAt(text, flow?.steps ?? [], -1, 'open: /');
      onChange(res.text);
      setFocusLine({ line: res.insertedLine, nonce: Date.now() });
      return;
    }
    if (d.fix === 'harden' && stepIdx !== null) {
      const sugg = results[stepIdx]?.harden_suggestion;
      if (sugg && sugg.length > 0) {
        onHarden(stepIdx, sugg);
        return;
      }
      const block = flow ? extractStepBlock(text, flow.steps, stepIdx) : undefined;
      openInlineEdit({
        prompt: lang === 'ja' ? 'この assert を決定論的な expect ステップに置き換える' : 'Replace this natural-language assert with a deterministic expect step',
        scopeLabel: t('editor.inline.scopeStep', { n: stepIdx + 1 }),
        selection: block ?? undefined,
      });
      return;
    }
    if (d.fix === 'add_verification' && stepIdx !== null) {
      const res = insertStepAt(text, flow?.steps ?? [], stepIdx, 'expect: { role: heading }');
      onChange(res.text);
      setFocusLine({ line: res.insertedLine, nonce: Date.now() });
      return;
    }
    const block = flow && stepIdx !== null ? extractStepBlock(text, flow.steps, stepIdx) : undefined;
    openInlineEdit({
      prompt: lang === 'ja' ? `次の診断を修正する: ${d.code} ${d.message}` : `Fix diagnostic ${d.code}: ${d.message}`,
      scopeLabel: stepIdx !== null ? t('editor.inline.scopeStep', { n: stepIdx + 1 }) : t('editor.inline.scopeWhole'),
      selection: block ?? undefined,
    });
  };

  // ライブビューポートに表示するステップ（実行中は最新撮影、それ以外はアクティブステップ → 失敗ステップ → 最後の撮影）
  const shotsSteps = useMemo(() => railSteps.filter((r) => r.result?.screenshot), [railSteps]);
  const viewportStep = useMemo(() => {
    if (!artifactBase || shotsSteps.length === 0) return null;
    if (running) return shotsSteps[shotsSteps.length - 1];
    if (activeStepIdx !== null && railSteps[activeStepIdx]?.result?.screenshot) return railSteps[activeStepIdx];
    return shotsSteps.find((s) => s.result?.status === 'failed') ?? shotsSteps[shotsSteps.length - 1];
  }, [artifactBase, shotsSteps, running, activeStepIdx, railSteps]);

  if (!entry && !draft) {
    return <div className="p-6 text-mute">{t('editor.flowNotFound', { id: flowId })}</div>;
  }

  const counts = {
    error: richDiags.filter((d) => d.severity === 'error').length,
    warning: richDiags.filter((d) => d.severity === 'warning').length,
    info: richDiags.filter((d) => d.severity === 'info').length,
  };
  const passedCount = Object.values(results).filter((r) => r.status === 'passed').length;
  const lastStatus = running ? 'running' : report?.status;
  const cachedCount = analysis?.cached_entries ?? 0;

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* ツールバー */}
      <div className="flex h-11 shrink-0 items-center gap-2 overflow-hidden border-b border-line bg-ink-1/40 px-3 whitespace-nowrap">
        <div className="flex min-w-0 flex-1 items-center gap-2" title={entry?.rel_path}>
          <span className="truncate text-[13.5px] font-semibold">{flow?.title ?? flowId}</span>
          {dirty && <span className="h-2 w-2 shrink-0 rounded-full bg-ember" title={t('common.unsavedChanges')} />}
          {lastStatus && (
            <button type="button" onClick={() => report && openTab('run', report.id, t('tab.run', { id: report.flow_id }))}
              className="flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[11.5px] hover:bg-ink-2" style={{ color: STATUS_COLOR[lastStatus] }}>
              {lastStatus === 'running' ? <Spinner size={10} /> : lastStatus === 'passed' ? <CheckCircle2 size={11} /> : <CircleAlert size={11} />}
              {lastStatus === 'running'
                ? t('editor.runningProgress', { done: passedCount, total: flow?.steps.length ?? 0 })
                : `${lastStatus === 'passed' ? t('status.passed') : t('status.failed')}${report ? ` ${fmtAgo(report.started_at)}` : ''}`}
              {stale && <span className="hidden text-mute 2xl:inline"> {t('editor.staleNote')}</span>}
            </button>
          )}
        </div>

        {health && (
          <div className="hidden w-28 shrink-0 xl:block" title={t('editor.determinismHint', { pct: health.determinism })}>
            <div className="mb-0.5 flex justify-between text-[10.5px] text-mute">
              <span>{t('editor.determinism')}</span>
              <span className="font-mono text-fg-2">{health.determinism}%</span>
            </div>
            <DeterminismBar det={health.deterministic_steps} cached={health.act_cached} ai={health.act_steps - health.act_cached} judge={health.assert_steps} height={3} />
          </div>
        )}

        <div className="flex shrink-0 items-center gap-1">
          <Button variant="ghost" icon={<Sparkles size={13} className="text-ember" />} onClick={() => openInlineEdit()} title={t('editor.aiEditTitle')}>
            {t('editor.aiEdit')}<span className="hidden xl:inline"> <Kbd>⌘K</Kbd></span>
          </Button>
          <Button variant="ghost" icon={<ShieldCheck size={13} />} onClick={doReview} disabled={busyAi} title={t('editor.reviewTitle')}>
            <span className="hidden lg:inline">{t('editor.review')}</span>
          </Button>
          <span className="mx-0.5 h-4 w-px bg-line" />
          <Button variant="ghost" icon={<Database size={13} className={cachedCount > 0 ? 'text-tide' : ''} />}
            onClick={() => setState({ cacheModalFlowId: flowId })} title={t('editor.cacheBtnTitle')}>
            <span className="hidden 2xl:inline">{t('editor.cacheBtn')}</span>
            {cachedCount > 0 && <span className="rounded bg-tide-dim px-1 font-mono text-[10px] text-tide">{cachedCount}</span>}
          </Button>
          <IconButton icon={<FileCode2 size={14} />} title={t('editor.exportBtnTitle')} onClick={() => setState({ exportModalFlowId: flowId })} />
          <IconButton icon={<WrapText size={14} />} title={t('editor.toggleWrap')} active={wordWrap} onClick={() => setState({ wordWrap: !wordWrap })} />
          <IconButton icon={<Columns2 size={14} />} title={t('editor.toggleRail')} active={stepRailOpen} onClick={() => setState({ stepRailOpen: !stepRailOpen })} />
          <span className="mx-0.5 h-4 w-px bg-line" />
          <Button variant="ghost" icon={<Save size={13} />} onClick={doSave} disabled={!dirty} title={t('editor.saveTitle')}>
            <span className="hidden lg:inline">{t('common.save')}</span>
          </Button>
          {running ? (
            <Button variant="danger" icon={<Square size={12} />} onClick={() => live?.jobId && api.cancelJob(live.jobId)}>{t('common.stop')}</Button>
          ) : (
            <div className="flex">
              <Button variant="primary" icon={<Play size={12} />} onClick={() => doRun()} disabled={!flow} title={t('editor.runTitle')} className="rounded-r-none">{t('common.run')}</Button>
              <div className="relative">
                <button type="button" onClick={() => setMenu(!menu)} aria-label={t('editor.runMenuAria')} className="flex h-7 items-center rounded-r-md border-l border-ink-0/30 bg-steel px-1 text-ink-0 hover:brightness-110">
                  <ChevronDown size={13} />
                </button>
                {menu && <RunMenu onClose={() => setMenu(false)} flowId={flowId} doRun={doRun} />}
              </div>
            </div>
          )}
        </div>
      </div>

      {missingEnv.length > 0 && (
        <div className="flex shrink-0 items-center gap-2 border-b border-ember/30 bg-ember/10 px-3 py-1.5 text-[12px] text-[#ffd59a]">
          <AlertTriangle size={13} className="shrink-0" />
          <span className="min-w-0 flex-1">{t('editor.missingEnvBanner', { names: missingEnv.join(', ') })}</span>
          <Button size="sm" variant="subtle" onClick={() => openTab('settings', repo, t('tab.settings'))}>{t('editor.configureSecrets')}</Button>
        </div>
      )}

      {inlineOpen && <InlineEditBar flowId={flowId} getSelection={selection} diags={health?.diagnostics ?? []} lastFailed={report?.status === 'failed'} />}

      <div className="flex min-h-0 flex-1">
        {/* エディタ */}
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="min-h-0 flex-1">
            <YamlEditor
              value={text}
              onChange={onChange}
              diagnostics={cmDiags}
              markers={markers}
              lineClasses={lineClasses}
              wordWrap={wordWrap}
              completionHints={completionHints}
              onSave={doSave}
              onRun={() => doRun()}
              onRunStrict={() => doRun({ strict: true })}
              onInlineEdit={() => openInlineEdit()}
              onCursorChange={onCursorChange}
              onGutterClick={(line) => {
                const idx = flow ? stepIndexForLine(text, flow.steps, line) : null;
                if (idx !== null) setActiveStepIdx(idx);
              }}
              focusLine={focusLine}
              handleRef={editorHandle}
            />
          </div>

          {/* 問題パネル（1 クリック Quick Fix 付き） */}
          {richDiags.length > 0 && (
            <div className="shrink-0 border-t border-line bg-ink-1">
              <div className="flex h-7 items-center gap-3 px-3 text-[11.5px] text-fg-2">
                <button type="button" onClick={() => setShowProblems(!showProblems)} className="flex items-center gap-2 hover:text-fg">
                  <ChevronDown size={12} className={`transition-transform ${showProblems ? '' : '-rotate-90'}`} />
                  <span>{t('editor.problems')}</span>
                  {counts.error > 0 && <span className="flex items-center gap-1 text-fail"><CircleAlert size={11} />{counts.error}</span>}
                  {counts.warning > 0 && <span className="flex items-center gap-1 text-ember"><AlertTriangle size={11} />{counts.warning}</span>}
                  {counts.info > 0 && <span className="flex items-center gap-1 text-steel"><Info size={11} />{counts.info}</span>}
                </button>
                <div className="flex-1" />
                {richDiags.length > 1 && (
                  <button type="button" onClick={() => openInlineEdit({
                    prompt: lang === 'ja'
                      ? `次の静的診断をすべて解消する:\n${richDiags.map((d) => `- ${d.message}`).join('\n')}`
                      : `Fix all static lint diagnostics:\n${richDiags.map((d) => `- ${d.message}`).join('\n')}`,
                  })} className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-ember hover:bg-ink-2">
                    <Sparkles size={11} />{t('editor.quickFix.fixAllAi')}
                  </button>
                )}
              </div>
              {showProblems && (
                <ul className="max-h-36 overflow-auto border-t border-line/60 py-1">
                  {richDiags.map((d, i) => {
                    const quickLabel = d.diag
                      ? d.diag.fix === 'add_open'
                        ? t('editor.quickFix.addOpen')
                        : d.diag.fix === 'add_verification'
                          ? t('editor.quickFix.addVerify')
                          : d.diag.fix === 'harden'
                            ? (d.diag.step !== null && (results[d.diag.step]?.harden_suggestion.length ?? 0) > 0
                              ? t('editor.quickFix.harden')
                              : t('editor.quickFix.aiFix'))
                            : t('editor.quickFix.aiFix')
                      : null;
                    return (
                      <li key={i} className="flex items-center gap-2 px-3 py-0.5 text-[12px] hover:bg-ink-2">
                        <button type="button" onClick={() => setFocusLine({ line: d.line, nonce: Date.now() })} className="flex min-w-0 flex-1 items-start gap-2 text-left">
                          {d.severity === 'error' ? <CircleAlert size={12} className="mt-0.5 shrink-0 text-fail" /> : d.severity === 'warning' ? <AlertTriangle size={12} className="mt-0.5 shrink-0 text-ember" /> : <Info size={12} className="mt-0.5 shrink-0 text-steel" />}
                          <span className="truncate text-fg-2">{d.message}</span>
                        </button>
                        {d.diag && quickLabel && (
                          <button type="button" onClick={() => runQuickFix(d.diag!)}
                            className="inline-flex shrink-0 items-center gap-1 rounded bg-ink-3 px-1.5 py-0.5 text-[10.5px] text-steel hover:bg-steel-dim">
                            {d.diag.fix === 'harden' ? <Lock size={10} /> : <Wand2 size={10} />}{quickLabel}
                          </button>
                        )}
                        <span className="shrink-0 font-mono text-[11px] text-mute">L{d.line}</span>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}
        </div>

        {/* リサイズハンドル + ステップレール */}
        {stepRailOpen && (
          <>
            <div
              className="w-[3px] shrink-0 cursor-col-resize bg-line/80 transition-colors hover:bg-steel"
              onMouseDown={(e) => {
                e.preventDefault();
                const startX = e.clientX;
                const startW = railWidth;
                document.body.style.userSelect = 'none';
                const move = (ev: MouseEvent) => setState({ railWidth: Math.min(640, Math.max(260, startW - (ev.clientX - startX))) });
                const up = () => {
                  document.body.style.userSelect = '';
                  window.removeEventListener('mousemove', move);
                  window.removeEventListener('mouseup', up);
                };
                window.addEventListener('mousemove', move);
                window.addEventListener('mouseup', up);
              }}
            />

            <aside className="flex min-h-0 shrink-0 flex-col bg-ink-1" style={{ width: railWidth }}>
              <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-line px-3">
                <div className="flex items-center gap-1.5 text-[12px] font-semibold text-fg-2">
                  <span>{t('editor.steps')}</span>
                  {flow && <span className="font-mono text-[11px] font-normal text-mute">{flow.steps.length}</span>}
                </div>
                <div className="flex items-center gap-2">
                  <RailLegend />
                  {shotsSteps.length > 0 && (
                    <IconButton icon={<Eye size={13} />} title={t('editor.livePreview')} active={showViewport} onClick={() => setShowViewport(!showViewport)} className="!h-6 !w-6" />
                  )}
                </div>
              </div>

              {/* ライブ / 選択ステップの画面プレビュー */}
              {showViewport && viewportStep && artifactBase && (
                <div className="shrink-0 border-b border-line bg-ink-0/70 p-2">
                  <div className="mb-1 flex items-center justify-between text-[11px]">
                    <span className="flex items-center gap-1.5 font-mono text-fg-2">
                      {running && <span className="h-1.5 w-1.5 rounded-full bg-ember cm-step-running" />}
                      {t('editor.stepPreviewTitle', { n: viewportStep.index + 1, total: railSteps.length })}
                    </span>
                    <div className="flex items-center gap-0.5">
                      {shotsSteps.length > 1 && (
                        <>
                          <button type="button" onClick={() => {
                            const pos = shotsSteps.findIndex((x) => x.index === viewportStep.index);
                            const prev = shotsSteps[(pos - 1 + shotsSteps.length) % shotsSteps.length];
                            if (prev) setActiveStepIdx(prev.index);
                          }} className="rounded p-0.5 text-mute hover:bg-ink-2 hover:text-fg"><ChevronLeft size={12} /></button>
                          <button type="button" onClick={() => {
                            const pos = shotsSteps.findIndex((x) => x.index === viewportStep.index);
                            const next = shotsSteps[(pos + 1) % shotsSteps.length];
                            if (next) setActiveStepIdx(next.index);
                          }} className="rounded p-0.5 text-mute hover:bg-ink-2 hover:text-fg"><ChevronRight size={12} /></button>
                        </>
                      )}
                      <button type="button" onClick={() => setPreview({
                        src: `${artifactBase}/${viewportStep.result!.screenshot}`,
                        caption: `${viewportStep.index + 1}. ${describeStep(viewportStep.step)}`,
                      })} className="rounded p-0.5 text-mute hover:bg-ink-2 hover:text-fg" title={t('run.zoomScreenshot')}>
                        <Maximize2 size={11} />
                      </button>
                    </div>
                  </div>
                  <button type="button" onClick={() => setPreview({
                    src: `${artifactBase}/${viewportStep.result!.screenshot}`,
                    caption: `${viewportStep.index + 1}. ${describeStep(viewportStep.step)}`,
                  })} className="group relative block w-full overflow-hidden rounded border border-line hover:border-steel">
                    <img src={`${artifactBase}/${viewportStep.result!.screenshot}`} alt="" className="max-h-36 w-full object-cover object-top" />
                    {viewportStep.result?.url && (
                      <div className="truncate border-t border-line bg-ink-1/90 px-2 py-0.5 text-left font-mono text-[10px] text-mute">
                        {viewportStep.result.url}
                      </div>
                    )}
                  </button>
                </div>
              )}

              <div className="min-h-0 flex-1 overflow-auto">
                {flow ? (
                  <StepRail
                    steps={railSteps}
                    activeIndex={activeStepIdx}
                    start={flow.start}
                    artifactBase={artifactBase}
                    onFocus={(i) => setState({ focusStep: { flowId, index: i, nonce: Date.now() } })}
                    onRunTo={(i) => doRun({ stopAfter: i })}
                    onHarden={onHarden}
                    onInline={onInline}
                    onClearStepCache={onClearStepCache}
                    onPreview={(src, caption) => setPreview({ src, caption })}
                    onAiEditStep={onAiEditStep}
                    onMoveStep={onMoveStep}
                    onDuplicateStep={onDuplicateStep}
                    onDeleteStep={onDeleteStep}
                    onAddStep={onAddStep}
                  />
                ) : (
                  <div className="p-4 text-[12px] text-fail">{t('editor.yamlErrorHint')}</div>
                )}
              </div>
              {report && !running && <RunSummaryStrip report={report} />}
            </aside>
          </>
        )}
      </div>

      {preview && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink-0/85 p-8" onClick={() => setPreview(null)} role="dialog" aria-label={t('editor.screenshotAria')}>
          <figure className="max-h-full max-w-5xl" onClick={(e) => e.stopPropagation()}>
            <img src={preview.src} alt={preview.caption} className="max-h-[80vh] rounded-lg border border-line-strong" />
            <figcaption className="mt-2 flex items-center justify-between text-[12px] text-fg-2">
              {preview.caption}
              <IconButton icon={<X size={14} />} title={t('common.close')} onClick={() => setPreview(null)} />
            </figcaption>
          </figure>
        </div>
      )}
    </div>
  );
}

function RailLegend() {
  const { t } = useI18n();
  const item = (c: string, label: string) => (
    <span className="flex items-center gap-1"><span className="h-2 w-[3px] rounded-full" style={{ background: c }} />{label}</span>
  );
  return (
    <div className="hidden items-center gap-2 text-[10px] text-mute sm:flex">
      {item('#3d6a9a', t('editor.legend.action'))}
      {item('var(--color-steel)', t('editor.legend.verify'))}
      {item('var(--color-ember)', t('editor.legend.ai'))}
      {item('var(--color-tide)', t('editor.legend.cached'))}
      {item('var(--color-orchid)', t('editor.legend.aiJudge'))}
    </div>
  );
}

function RunSummaryStrip({ report }: { report: RunReport }) {
  const { t } = useI18n();
  const c = report.cache;
  const cost = report.ai_calls.reduce((a, x) => a + (x.cost_usd ?? 0), 0);
  return (
    <button type="button" onClick={() => openTab('run', report.id, t('tab.run', { id: report.flow_id }))}
      className="shrink-0 border-t border-line px-3 py-2 text-left text-[11.5px] text-mute hover:bg-ink-2" title={t('editor.strip.openReport')}>
      <div className="flex items-center gap-2">
        <span style={{ color: STATUS_COLOR[report.status] }} className="font-semibold">
          {report.status === 'passed' ? t('status.passed') : report.status === 'failed' ? t('status.failed') : report.status}
        </span>
        <span>{fmtMs(report.duration_ms)}</span>
        <span>{t('editor.strip.aiCalls', { n: report.ai_calls.length, cost: cost > 0 ? ` ($${cost.toFixed(3)})` : '' })}</span>
        {report.strict_cache && <span className="text-steel">strict</span>}
      </div>
      {report.error && <div className="mt-0.5 line-clamp-2 text-[#ffb3b3]">{report.error}</div>}
      <div className="mt-0.5">
        {t('editor.strip.cache', { replayed: c.replayed, handedOff: c.handed_off, missed: c.missed, saved: c.saved })}
      </div>
    </button>
  );
}

function RunMenu({ onClose, flowId, doRun }: { onClose: () => void; flowId: string; doRun: (o?: any) => void }) {
  const { t } = useI18n();
  const repo = useStore((s) => s.repo)!;
  const item = (icon: React.ReactNode, label: string, hint: string, fn: () => void, danger = false) => (
    <button type="button" onClick={() => { onClose(); fn(); }} className={`flex w-full items-start gap-2 rounded px-2 py-1.5 text-left hover:bg-ink-3 ${danger ? 'text-fail' : ''}`}>
      <span className="mt-0.5">{icon}</span>
      <span>
        <span className="block text-[12.5px]">{label}</span>
        <span className="block text-[11px] text-mute">{hint}</span>
      </span>
    </button>
  );
  return (
    <>
      <div className="fixed inset-0 z-30" onClick={onClose} />
      <div className="absolute top-8 right-0 z-40 w-72 rounded-lg border border-line-strong bg-ink-2 p-1 shadow-2xl shadow-black/40">
        {item(<ShieldCheck size={13} className="text-steel" />, t('editor.menu.strict'), t('editor.menu.strictHint'), () => doRun({ strict: true }))}
        {item(<Monitor size={13} />, t('editor.menu.headed'), t('editor.menu.headedHint'), () => doRun({ headed: true }))}
        {item(<FileCode2 size={13} />, t('editor.menu.export'), t('editor.menu.exportHint'), () => setState({ exportModalFlowId: flowId }))}
        {item(<Database size={13} className="text-tide" />, t('editor.menu.viewCache'), t('editor.menu.viewCacheHint'), () => setState({ cacheModalFlowId: flowId }))}
        {item(<Eraser size={13} />, t('editor.menu.clearCache'), t('editor.menu.clearCacheHint'), () => api.clearCache(repo, flowId).then(() => { refreshWorkspace(); toast(t('editor.menu.cacheCleared')); }))}
        <div className="my-1 border-t border-line" />
        {item(<Copy size={13} />, t('sidebar.duplicate'), '', () => duplicateFlow(flowId))}
        {item(<Pencil size={13} />, t('common.rename'), t('editor.menu.renameHint'), () => renameFlow(flowId))}
        {item(<Trash2 size={13} />, t('editor.menu.deleteFlow'), t('editor.menu.deleteHint'), () => deleteFlow(flowId), true)}
      </div>
    </>
  );
}

function InlineEditBar({ flowId, getSelection, diags, lastFailed }: {
  flowId: string; getSelection: () => string; diags: Diagnostic[]; lastFailed: boolean;
}) {
  const { t, lang } = useI18n();
  const repo = useStore((s) => s.repo)!;
  const initialPrompt = useStore((s) => s.inlineEditPrompt);
  const scope = useStore((s) => s.inlineEditScope);
  const activeJobId = useStore((s) => s.inlineEditJobId);
  const runningJob = useStore((s) => (activeJobId ? s.jobs.find((j) => j.id === activeJobId) : undefined));
  const [value, setValue] = useState(initialPrompt);
  const [sel] = useState(() => scope?.selection ?? getSelection());
  const [histIdx, setHistIdx] = useState(-1);
  const ref = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setValue(initialPrompt);
  }, [initialPrompt]);
  useEffect(() => ref.current?.focus(), []);

  const close = () => setState({ inlineEdit: false, inlineEditPrompt: '', inlineEditScope: null });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const submit = async () => {
    if (!value.trim() || runningJob?.status === 'running') return;
    pushPromptHistory(value.trim());
    const jobId = await startJob(api.edit({ repo, id: flowId, text: currentText(flowId), instruction: value.trim(), selection: sel || undefined }), false);
    if (jobId) setState({ inlineEditJobId: jobId });
  };

  // コンテキストに応じた候補チップ
  const examples: string[] = [];
  if (lastFailed) examples.push(lang === 'ja' ? '直近の実行の失敗原因を修正する' : 'Fix the failure from the latest run');
  if (diags.length > 0) examples.push(lang === 'ja' ? `lint 指摘（${diags[0].code}）を解消する` : `Fix lint issue (${diags[0].code})`);
  examples.push(t('editor.inline.ex1'), t('editor.inline.ex2'), t('editor.inline.ex3'));
  const shownExamples = [...new Set(examples)].slice(0, 4);

  const isRunning = runningJob?.status === 'running';
  const lastLog = runningJob?.logs.at(-1)?.message;
  const scopeBadge = scope?.label ?? (sel ? t('editor.inline.selectionLines', { n: sel.split('\n').length }) : t('editor.inline.scopeWhole'));

  return (
    <div className="shrink-0 border-b border-line bg-ink-1 px-3 py-2">
      <div className="flex items-center gap-2 rounded-lg border border-ember/55 bg-ink-0 px-2.5 py-1.5 shadow-[0_0_0_3px_rgba(255,181,71,0.08)]">
        {isRunning ? <Spinner size={14} className="shrink-0 text-ember" /> : <Sparkles size={14} className="shrink-0 text-ember" />}
        <span className="shrink-0 rounded bg-ember-dim/80 px-1.5 py-0.5 text-[10.5px] font-medium text-ember">{scopeBadge}</span>
        {isRunning ? (
          <div className="min-w-0 flex-1 truncate text-[12.5px] text-fg-2">
            <span className="font-semibold text-ember">{t('editor.inline.running')}</span>
            {lastLog && <span className="ml-2 font-mono text-[11.5px] text-mute">{lastLog}</span>}
          </div>
        ) : (
          <input ref={ref} value={value} onChange={(e) => { setValue(e.target.value); setHistIdx(-1); }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) submit();
              if (e.key === 'Escape') close();
              if (e.key === 'ArrowUp') {
                const hist = loadPromptHistory();
                if (hist.length > 0) {
                  e.preventDefault();
                  const next = Math.min(hist.length - 1, histIdx + 1);
                  setHistIdx(next);
                  setValue(hist[next]);
                }
              }
              if (e.key === 'ArrowDown' && histIdx >= 0) {
                e.preventDefault();
                const hist = loadPromptHistory();
                const next = histIdx - 1;
                setHistIdx(next);
                setValue(next >= 0 ? hist[next] : '');
              }
            }}
            placeholder={sel ? t('editor.inline.placeholderSelection') : t('editor.inline.placeholderFlow')}
            className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-mute" />
        )}
        {isRunning ? (
          <Button size="sm" variant="ghost" onClick={() => activeJobId && api.cancelJob(activeJobId)}>{t('common.stop')}</Button>
        ) : (
          <>
            <span className="hidden text-[10.5px] text-mute sm:inline">{t('editor.inline.historyHint')}</span>
            <Kbd>Enter</Kbd>
          </>
        )}
        <IconButton icon={<X size={13} />} title={t('editor.inline.close')} onClick={close} />
      </div>
      {!isRunning && (
        <div className="mt-1.5 flex flex-wrap gap-1.5 pl-1">
          {shownExamples.map((x) => (
            <button key={x} type="button" onClick={() => { setValue(x); ref.current?.focus(); }}
              className="rounded-full border border-line px-2 py-0.5 text-[11px] text-mute hover:border-line-strong hover:bg-ink-2 hover:text-fg-2">{x}</button>
          ))}
        </div>
      )}
    </div>
  );
}
