// フローのエディタ画面: ツールバー・YAML エディタ・インライン AI 編集（⌘K）・ステップレール・問題一覧。
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle, CheckCircle2, ChevronDown, FileCode2, Play, Save, Search, ShieldCheck, Sparkles, Square, Trash2, X,
  CircleAlert, Info, Pencil, Eraser, Monitor,
} from 'lucide-react';
import { api } from '../lib/api';
import { currentText, deleteFlow, renameFlow, runFlow, saveFlow, startJob } from '../lib/actions';
import { useI18n } from '../lib/i18n';
import { getState, openTab, setState, toast, useStore } from '../lib/store';
import type { FlowEntry, RunReport, StepResult } from '../lib/types';
import { STATUS_COLOR, fmtAgo, fmtMs, railColor } from '../lib/steps';
import { Button, DeterminismBar, IconButton, Kbd, Spinner } from './ui';
import { StepRail, type RailStep } from './StepRail';
import { YamlEditor, type LineDiag, type LineMarker, type YamlEditorHandle } from './YamlEditor';

export function FlowEditor({ flowId }: { flowId: string }) {
  const { lang, t } = useI18n();
  const repo = useStore((s) => s.repo)!;
  const entry = useStore((s) => s.ws?.flows.find((f) => f.id === flowId));
  const draft = useStore((s) => s.drafts[flowId]);
  const liveRunId = useStore((s) => s.latestRunByFlow[flowId]);
  const live = useStore((s) => (liveRunId ? s.live[liveRunId] : undefined));
  const jobs = useStore((s) => s.jobs);
  const focusStep = useStore((s) => s.focusStep);
  const inlineOpen = useStore((s) => s.inlineEdit);
  const text = draft ?? entry?.text ?? '';
  const dirty = draft !== undefined && draft !== entry?.text;

  const [analysis, setAnalysis] = useState<FlowEntry | null>(entry ?? null);
  const [report, setReport] = useState<RunReport | null>(null);
  const [preview, setPreview] = useState<{ src: string; caption: string } | null>(null);
  const [focusLine, setFocusLine] = useState<{ line: number; nonce: number } | null>(null);
  const [railWidth, setRailWidth] = useState(380);
  const [showProblems, setShowProblems] = useState(true);
  const [menu, setMenu] = useState(false);
  const editorHandle = useRef<YamlEditorHandle>({ view: null });
  const [missingEnv, setMissingEnv] = useState<string[]>([]);
  useEffect(() => {
    api.secrets(repo).then((xs) => setMissingEnv(xs.filter((x) => x.used_by.includes(flowId) && !x.stored && !x.in_env).map((x) => x.name))).catch(() => {});
  }, [repo, flowId, entry?.text, live?.status]);

  // 入力中のライブ診断（保存しなくても lint とキャッシュ状況を出す。言語切替でも再取得）
  useEffect(() => {
    const timer = setTimeout(() => {
      api.lint(repo, flowId, text).then(setAnalysis).catch(() => {});
    }, 220);
    return () => clearTimeout(timer);
  }, [repo, flowId, text, entry?.cached_entries, lang]);

  // 直近の実行レポート
  const loadReport = () =>
    api.runs(repo, flowId).then((list) => (list[0] ? api.report(repo, list[0].id).then(setReport) : setReport(null))).catch(() => {});
  useEffect(() => {
    loadReport();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repo, flowId]);
  useEffect(() => {
    if (live && live.status !== 'running' && live.status !== 'queued') loadReport();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live?.status]);

  useEffect(() => {
    if (focusStep && focusStep.flowId === flowId) {
      const line = analysis?.flow?.steps[focusStep.index]?.line;
      if (line) setFocusLine({ line, nonce: focusStep.nonce });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusStep]);

  const flow = analysis?.flow ?? null;
  const health = analysis?.health ?? null;
  const running = !!live && (live.status === 'running' || live.status === 'queued');
  const runJob = live?.jobId ? jobs.find((j) => j.id === live.jobId) : undefined;
  const busyAi = jobs.some((j) => j.status === 'running' && j.flow_id === flowId && j.kind !== 'run');

  // ステップ結果: 実行中ならライブ、それ以外は直近のレポート（同じ YAML のときだけ）
  const results: Record<number, StepResult> = useMemo(() => {
    if (live && (running || Object.keys(live.steps).length > 0) && live.runId !== report?.id) return live.steps;
    if (report && report.flow_text.trim() === text.trim()) return Object.fromEntries(report.steps.map((s) => [s.index, s]));
    if (report) {
      const out: Record<number, StepResult> = {};
      flow?.steps.forEach((st, i) => {
        const r = report.steps[i];
        if (r && r.keyword === (st.kind === 'dbl_click' ? 'dblclick' : st.kind)) out[i] = { ...r, status: r.status, screenshot: r.screenshot };
      });
      return out;
    }
    return {};
  }, [live, running, report, text, flow]);
  const stale = !!report && report.flow_text.trim() !== text.trim() && !running;

  const cachedSet = new Set(analysis?.cached_steps ?? []);
  const railSteps: RailStep[] = (flow?.steps ?? []).map((step, index) => ({
    index, step, cached: cachedSet.has(index), result: results[index], running: running && live?.current === index,
  }));

  const diags: LineDiag[] = useMemo(() => {
    const out: LineDiag[] = [];
    if (analysis?.parse_error) out.push({ line: analysis.parse_error.line ?? 1, severity: 'error', message: analysis.parse_error.message });
    for (const d of health?.diagnostics ?? []) if (d.line) out.push({ line: d.line, severity: d.severity, message: `${d.code}: ${d.message}` });
    return out;
  }, [analysis, health]);

  const markers: LineMarker[] = railSteps.filter((r) => r.step.line).map((r) => {
    const st = r.running ? 'running' : r.result?.status;
    return {
      line: r.step.line!,
      color: st && st !== 'pending' ? STATUS_COLOR[st] : railColor(r.step.kind, r.cached),
      running: r.running,
      title: st ? `${r.index + 1}: ${st}` : `${r.index + 1}`,
    };
  });
  const lineClasses = railSteps.flatMap((r) => {
    if (!r.step.line) return [];
    if (r.running) return [{ line: r.step.line, cls: 'cm-line-running' }];
    if (r.result?.status === 'failed' && !stale) return [{ line: r.step.line, cls: 'cm-line-failed' }];
    return [];
  });

  const onChange = (v: string) => setState((s) => ({ drafts: { ...s.drafts, [flowId]: v } }));
  const doSave = () => saveFlow(flowId).then(() => toast(t('common.saved'), 'success'));
  const doRun = (opts: Parameters<typeof runFlow>[1] = {}) => runFlow(flowId, opts);
  const selection = () => {
    const v = editorHandle.current.view;
    if (!v) return '';
    const r = v.state.selection.main;
    return r.empty ? '' : v.state.sliceDoc(r.from, r.to);
  };
  const doReview = () => startJob(api.review({ repo, id: flowId, text: currentText(flowId) }));
  const doExport = async () => {
    try {
      if (dirty) await saveFlow(flowId);
      const r = await api.exportFlow(repo, flowId, true);
      const warnings = r.warnings.length ? t('editor.exportedWarnings', { n: r.warnings.length }) : '';
      toast(t('editor.exported', { path: r.rel_path, coverage: r.coverage, warnings }), r.warnings.length ? 'info' : 'success');
    } catch (e) {
      toast(String((e as Error).message), 'error');
    }
  };
  const onHarden = async (index: number, steps: any[]) => {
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

  if (!entry && !draft) {
    return <div className="p-6 text-mute">{t('editor.flowNotFound', { id: flowId })}</div>;
  }

  const counts = { error: diags.filter((d) => d.severity === 'error').length, warning: diags.filter((d) => d.severity === 'warning').length, info: diags.filter((d) => d.severity === 'info').length };
  const passedCount = Object.values(results).filter((r) => r.status === 'passed').length;
  const lastStatus = running ? 'running' : report?.status;

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* ツールバー */}
      <div className="flex h-11 shrink-0 items-center gap-3 overflow-hidden border-b border-line px-3 whitespace-nowrap">
        <div className="flex min-w-0 flex-1 items-center gap-2" title={entry?.rel_path}>
          <span className="truncate text-[13.5px] font-semibold">{flow?.title ?? flowId}</span>
          {dirty && <span className="h-2 w-2 shrink-0 rounded-full bg-fg-2" title={t('common.unsavedChanges')} />}
          {lastStatus && (
            <span className="flex shrink-0 items-center gap-1 text-[11.5px]" style={{ color: STATUS_COLOR[lastStatus] }}>
              {lastStatus === 'running' ? <Spinner size={10} /> : lastStatus === 'passed' ? <CheckCircle2 size={11} /> : <CircleAlert size={11} />}
              {lastStatus === 'running'
                ? t('editor.runningProgress', { done: passedCount, total: flow?.steps.length ?? 0 })
                : `${lastStatus === 'passed' ? t('status.passed') : t('status.failed')}${report ? ` ${fmtAgo(report.started_at)}` : ''}`}
              {stale && <span className="hidden text-mute xl:inline"> {t('editor.staleNote')}</span>}
            </span>
          )}
        </div>
        {health && (
          <div className="hidden w-36 shrink-0 2xl:block" title={t('editor.determinismHint', { pct: health.determinism })}>
            <div className="mb-1 flex justify-between text-[11px] text-mute">
              <span>{t('editor.determinism')}</span>
              <span className="font-mono text-fg-2">{health.determinism}%</span>
            </div>
            <DeterminismBar det={health.deterministic_steps} cached={health.act_cached} ai={health.act_steps - health.act_cached} judge={health.assert_steps} />
          </div>
        )}
        <div className="flex shrink-0 items-center gap-1">
          <Button variant="ghost" icon={<Sparkles size={14} className="text-ember" />} onClick={() => setState({ inlineEdit: true })} title={t('editor.aiEditTitle')}>
            {t('editor.aiEdit')}<span className="hidden xl:inline"> <Kbd>⌘K</Kbd></span>
          </Button>
          <Button variant="ghost" icon={<ShieldCheck size={14} />} onClick={doReview} disabled={busyAi} title={t('editor.reviewTitle')}>{t('editor.review')}</Button>
          <Button variant="ghost" icon={<Save size={14} />} onClick={doSave} disabled={!dirty} title={t('editor.saveTitle')}>{t('common.save')}</Button>
          {running ? (
            <Button variant="danger" icon={<Square size={13} />} onClick={() => live?.jobId && api.cancelJob(live.jobId)}>{t('common.stop')}</Button>
          ) : (
            <div className="flex">
              <Button variant="primary" icon={<Play size={13} />} onClick={() => doRun()} disabled={!flow} title={t('editor.runTitle')} className="rounded-r-none">{t('common.run')}</Button>
              <div className="relative">
                <button type="button" onClick={() => setMenu(!menu)} aria-label={t('editor.runMenuAria')} className="flex h-7 items-center rounded-r-md border-l border-ink-0/30 bg-steel px-1 text-ink-0 hover:brightness-110">
                  <ChevronDown size={13} />
                </button>
                {menu && <RunMenu onClose={() => setMenu(false)} flowId={flowId} onExport={doExport} doRun={doRun} />}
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
      {inlineOpen && <InlineEditBar flowId={flowId} getSelection={selection} />}

      <div className="flex min-h-0 flex-1">
        {/* エディタ */}
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="min-h-0 flex-1">
            <YamlEditor value={text} onChange={onChange} diagnostics={diags} markers={markers} lineClasses={lineClasses}
              onSave={doSave} onRun={() => doRun()} onInlineEdit={() => setState({ inlineEdit: true })} focusLine={focusLine} handleRef={editorHandle} />
          </div>
          {diags.length > 0 && (
            <div className="shrink-0 border-t border-line bg-ink-1">
              <button type="button" onClick={() => setShowProblems(!showProblems)} className="flex h-7 w-full items-center gap-3 px-3 text-[11.5px] text-fg-2 hover:bg-ink-2">
                <span>{t('editor.problems')}</span>
                {counts.error > 0 && <span className="flex items-center gap-1 text-fail"><CircleAlert size={12} />{counts.error}</span>}
                {counts.warning > 0 && <span className="flex items-center gap-1 text-ember"><AlertTriangle size={12} />{counts.warning}</span>}
                {counts.info > 0 && <span className="flex items-center gap-1 text-steel"><Info size={12} />{counts.info}</span>}
                <ChevronDown size={12} className={`ml-auto transition-transform ${showProblems ? '' : '-rotate-90'}`} />
              </button>
              {showProblems && (
                <ul className="max-h-36 overflow-auto pb-1">
                  {diags.map((d, i) => (
                    <li key={i}>
                      <button type="button" onClick={() => setFocusLine({ line: d.line, nonce: Date.now() })} className="flex w-full items-start gap-2 px-3 py-0.5 text-left text-[12px] hover:bg-ink-2">
                        {d.severity === 'error' ? <CircleAlert size={12} className="mt-0.5 shrink-0 text-fail" /> : d.severity === 'warning' ? <AlertTriangle size={12} className="mt-0.5 shrink-0 text-ember" /> : <Info size={12} className="mt-0.5 shrink-0 text-steel" />}
                        <span className="text-fg-2">{d.message}</span>
                        <span className="ml-auto shrink-0 font-mono text-mute">L{d.line}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>

        {/* リサイズハンドル */}
        <div
          className="w-1 shrink-0 cursor-col-resize bg-line hover:bg-steel"
          onMouseDown={(e) => {
            const startX = e.clientX;
            const startW = railWidth;
            const move = (ev: MouseEvent) => setRailWidth(Math.min(720, Math.max(300, startW - (ev.clientX - startX))));
            const up = () => {
              window.removeEventListener('mousemove', move);
              window.removeEventListener('mouseup', up);
            };
            window.addEventListener('mousemove', move);
            window.addEventListener('mouseup', up);
          }}
        />

        {/* ステップレール */}
        <aside className="flex min-h-0 shrink-0 flex-col bg-ink-1" style={{ width: railWidth }}>
          <div className="flex h-9 shrink-0 items-center justify-between border-b border-line px-3">
            <div className="text-[12px] font-semibold text-fg-2">{t('editor.steps')}</div>
            <RailLegend />
          </div>
          <div className="min-h-0 flex-1 overflow-auto">
            {flow ? (
              <StepRail steps={railSteps} start={flow.start} artifactBase={live && live.runId !== report?.id && live.artifactBase ? live.artifactBase : report?.artifact_base}
                onFocus={(i) => setState({ focusStep: { flowId, index: i, nonce: Date.now() } })}
                onRunTo={(i) => doRun({ stopAfter: i })}
                onHarden={onHarden} onInline={onInline}
                onPreview={(src, caption) => setPreview({ src, caption })} />
            ) : (
              <div className="p-4 text-[12px] text-fail">{t('editor.yamlErrorHint')}</div>
            )}
          </div>
          {report && !running && <RunSummaryStrip report={report} jobLog={runJob?.logs.at(-1)?.message} />}
        </aside>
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
    <div className="flex items-center gap-2 text-[10.5px] text-mute">
      {item('#3d6a9a', t('editor.legend.action'))}
      {item('var(--color-steel)', t('editor.legend.verify'))}
      {item('var(--color-ember)', t('editor.legend.ai'))}
      {item('var(--color-tide)', t('editor.legend.cached'))}
      {item('var(--color-orchid)', t('editor.legend.aiJudge'))}
    </div>
  );
}

function RunSummaryStrip({ report, jobLog }: { report: RunReport; jobLog?: string }) {
  const { t } = useI18n();
  const c = report.cache;
  const cost = report.ai_calls.reduce((a, x) => a + (x.cost_usd ?? 0), 0);
  void jobLog;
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

function RunMenu({ onClose, flowId, onExport, doRun }: { onClose: () => void; flowId: string; onExport: () => void; doRun: (o?: any) => void }) {
  const { t } = useI18n();
  const repo = getState().repo!;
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
        {item(<FileCode2 size={13} />, t('editor.menu.export'), t('editor.menu.exportHint'), onExport)}
        {item(<Search size={13} />, t('editor.menu.viewCache'), t('editor.menu.viewCacheHint'), () => api.cache(repo, flowId).then((c) => {
          const n = Object.keys(c.entries).length;
          toast(n ? Object.values(c.entries).map((e) => t('editor.menu.cacheLine', { instruction: e.instruction, steps: e.steps.length, hits: e.hits })).join('\n') : t('editor.menu.noCache'));
        }))}
        {item(<Eraser size={13} />, t('editor.menu.clearCache'), t('editor.menu.clearCacheHint'), () => api.clearCache(repo, flowId).then(() => toast(t('editor.menu.cacheCleared'))))}
        <div className="my-1 border-t border-line" />
        {item(<Pencil size={13} />, t('common.rename'), t('editor.menu.renameHint'), () => renameFlow(flowId))}
        {item(<Trash2 size={13} />, t('editor.menu.deleteFlow'), t('editor.menu.deleteHint'), () => deleteFlow(flowId), true)}
      </div>
    </>
  );
}

function InlineEditBar({ flowId, getSelection }: { flowId: string; getSelection: () => string }) {
  const { t } = useI18n();
  const repo = useStore((s) => s.repo)!;
  const [value, setValue] = useState('');
  const [sel] = useState(getSelection);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => ref.current?.focus(), []);
  const close = () => setState({ inlineEdit: false });
  const submit = async () => {
    if (!value.trim()) return;
    close();
    await startJob(api.edit({ repo, id: flowId, text: currentText(flowId), instruction: value, selection: sel || undefined }));
  };
  const examples = [t('editor.inline.ex1'), t('editor.inline.ex2'), t('editor.inline.ex3')];
  return (
    <div className="shrink-0 border-b border-line bg-ink-1 px-3 py-2">
      <div className="flex items-center gap-2 rounded-lg border border-ember/50 bg-ink-0 px-2.5 py-1.5 shadow-[0_0_0_3px_rgba(255,181,71,0.08)]">
        <Sparkles size={14} className="shrink-0 text-ember" />
        <input ref={ref} value={value} onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) submit();
            if (e.key === 'Escape') close();
          }}
          placeholder={sel ? t('editor.inline.placeholderSelection') : t('editor.inline.placeholderFlow')}
          className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-mute" />
        {sel && <span className="shrink-0 rounded bg-ink-3 px-1.5 text-[11px] text-fg-2">{t('editor.inline.selectionLines', { n: sel.split('\n').length })}</span>}
        <Kbd>Enter</Kbd>
        <IconButton icon={<X size={13} />} title={t('editor.inline.close')} onClick={close} />
      </div>
      <div className="mt-1.5 flex flex-wrap gap-1.5 pl-1">
        {examples.map((x) => (
          <button key={x} type="button" onClick={() => setValue(x)} className="rounded-full border border-line px-2 py-0.5 text-[11px] text-mute hover:border-line-strong hover:text-fg-2">{x}</button>
        ))}
      </div>
    </div>
  );
}
