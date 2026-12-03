// リポジトリの E2E コマンドセンター: クイック操作・フロー健全性マトリクス・未カバージャーニー・折りたたみ可能な導入チェックリスト。
import { useState } from 'react';
import {
  Check, CheckCircle2, ChevronDown, CircleAlert, CircleDashed, GitBranch, Play, PlayCircle, RefreshCw, ScanSearch,
  Settings, ShieldCheck, Sparkles, Terminal,
} from 'lucide-react';
import { api } from '../lib/api';
import { runFlow, startJob } from '../lib/actions';
import { useI18n } from '../lib/i18n';
import { openTab, setState, useStore } from '../lib/store';
import type { RunSummary } from '../lib/types';
import { STATUS_COLOR, fmtAgo, fmtMs } from '../lib/steps';
import { Button, DeterminismBar, Pill, Spinner } from './ui';

export function Overview() {
  const { t } = useI18n();
  const repo = useStore((s) => s.repo)!;
  const ws = useStore((s) => s.ws);
  const scan = useStore((s) => s.scan);
  const rt = useStore((s) => s.runtime);
  const runs = useStore((s) => s.runs);
  const jobs = useStore((s) => s.jobs);

  const p = ws?.profile;
  const flows = ws?.flows ?? [];
  const healths = flows.map((f) => f.health).filter(Boolean) as NonNullable<(typeof flows)[0]['health']>[];
  const sum = (k: 'deterministic_steps' | 'act_cached' | 'act_steps' | 'assert_steps') => healths.reduce((a, h) => a + h[k], 0);
  const totals = { det: sum('deterministic_steps'), cached: sum('act_cached'), act: sum('act_steps'), judge: sum('assert_steps') };
  const allSteps = totals.det + totals.act + totals.judge;
  const determinism = allSteps ? Math.round(((totals.det + totals.cached) / allSteps) * 100) : 0;
  const latestByFlow = new Map<string, RunSummary>();
  for (const r of runs) if (!latestByFlow.has(r.flow_id)) latestByFlow.set(r.flow_id, r);
  const passing = [...latestByFlow.values()].filter((r) => r.status === 'passed').length;
  const hasStart = !!(ws?.config.base_url || ws?.config.start || p?.start);
  const strictReady = flows.length > 0 && totals.act === totals.cached && totals.judge === 0;
  const coreReady = !!rt?.runtime.ready && !!rt?.claude.available && !!p && hasStart && flows.length > 0;
  const [showSetup, setShowSetup] = useState(!coreReady);

  if (!ws) return null;

  const analyzing = jobs.some((j) => j.kind === 'analyze' && j.repo === repo && j.status === 'running');
  const installing = jobs.some((j) => j.kind === 'setup' && j.status === 'running');
  const generating = new Set(jobs.filter((j) => j.kind === 'generate' && j.status === 'running' && j.repo === repo).map((j) => j.flow_id));

  const uncoveredHigh = (p?.journeys ?? [])
    .filter((j) => !j.covered_by)
    .sort((a, b) => ({ high: 0, medium: 1, low: 2 }[a.priority] ?? 3) - ({ high: 0, medium: 1, low: 2 }[b.priority] ?? 3))
    .slice(0, 4);

  const steps: { done: boolean; title: string; body: React.ReactNode; action?: React.ReactNode }[] = [
    {
      done: !!rt?.runtime.ready && !!rt?.claude.available,
      title: t('overview.step1.title'),
      body: rt ? (
        <>
          {t('overview.step1.body', {
            node: rt.runtime.node ?? t('overview.step1.notDetected'),
            pw: rt.runtime.playwright_version ?? t('overview.step1.notInstalled'),
            browser: rt.runtime.chromium_installed ? 'Chromium' : rt.runtime.chrome_available ? 'Google Chrome' : t('overview.step1.notInstalled'),
            claude: rt.claude.version ?? t('overview.step1.notDetected'),
          })}
          {rt.runtime.hint && <div className="text-ember">{rt.runtime.hint}</div>}
        </>
      ) : t('common.checking'),
      action: rt && !rt.runtime.ready && (
        <Button size="sm" variant="primary" disabled={installing} icon={installing ? <Spinner size={12} /> : undefined}
          onClick={() => startJob(api.installRuntime(!rt.runtime.chrome_available))}>{t('overview.step1.action')}</Button>
      ),
    },
    {
      done: !!p,
      title: t('overview.step2.title'),
      body: p
        ? t('overview.step2.done', { framework: p.framework, screens: p.screens.length, journeys: p.journeys.length })
        : t('overview.step2.todo'),
      action: !p && <Button size="sm" variant="ember" disabled={analyzing} icon={analyzing ? <Spinner size={12} /> : <Sparkles size={12} />} onClick={() => startJob(api.analyze(repo))}>{analyzing ? t('overview.step2.analyzing') : t('overview.step2.action')}</Button>,
    },
    {
      done: hasStart,
      title: t('overview.step3.title'),
      body: ws.config.base_url
        ? t('overview.step3.external', { url: ws.config.base_url })
        : (ws.config.start ?? p?.start) ? <span className="font-mono">{(ws.config.start ?? p?.start)!.command}</span> : t('overview.step3.todo'),
      action: <Button size="sm" variant="ghost" onClick={() => openTab('settings', repo, t('tab.settings'))}>{t('common.settings')}</Button>,
    },
    {
      done: flows.length > 0,
      title: t('overview.step4.title'),
      body: flows.length ? t('overview.step4.done', { n: flows.length }) : t('overview.step4.todo'),
      action: !flows.length && <Button size="sm" variant="ember" icon={<Sparkles size={12} />} onClick={() => setState({ activity: 'coverage', sidebar: true })}>{t('overview.step4.action')}</Button>,
    },
    {
      done: flows.length > 0 && totals.act > 0 ? totals.act === totals.cached : runs.length > 0,
      title: t('overview.step5.title'),
      body: t('overview.step5.body'),
      action: flows.length > 0 && <Button size="sm" variant="subtle" icon={<Play size={12} />} onClick={() => startJob(api.runBatch(repo, []), false).then(() => setState({ bottom: true }))}>{t('overview.step5.action')}</Button>,
    },
    {
      done: strictReady,
      title: t('overview.step6.title'),
      body: (
        <>
          {t('overview.step6.bodyPrefix')}<span className="font-mono text-fg-2">cc-e2e-studio run --strict</span>{t('overview.step6.bodySuffix')}
          {!strictReady && flows.length > 0 && <div className="text-mute">{t('overview.step6.remaining', { uncached: totals.act - totals.cached, asserts: totals.judge })}</div>}
        </>
      ),
    },
  ];
  const doneCount = steps.filter((s) => s.done).length;

  return (
    <div className="@container h-full overflow-auto">
      <div className="mx-auto max-w-5xl px-7 py-7">
        {/* ヘッダー + クイックアクションバー */}
        <header className="mb-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <h1 className="text-[21px] font-semibold tracking-tight">{ws.repo_name}</h1>
              <div className="mt-0.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-mute">
                <span className="truncate font-mono">{ws.repo_root}</span>
                {scan?.git.branch && <span className="flex shrink-0 items-center gap-1"><GitBranch size={12} />{scan.git.branch}{scan.git.head ? ` @ ${scan.git.head}` : ''}{scan.git.dirty ? t('overview.dirty') : ''}</span>}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Button variant="primary" icon={<PlayCircle size={13} />} disabled={flows.length === 0}
                onClick={() => startJob(api.runBatch(repo, []), false).then(() => setState({ bottom: true }))}>
                {t('overview.runAll')}
              </Button>
              <Button variant="subtle" icon={<ShieldCheck size={13} className="text-steel" />} disabled={flows.length === 0}
                onClick={() => startJob(api.runBatch(repo, [], true), false).then(() => setState({ bottom: true }))}>
                {t('overview.runAllStrict')}
              </Button>
              <Button variant="ember" icon={<Sparkles size={13} />} onClick={() => setState({ aiPanel: true })}>
                {t('overview.newFlowAi')}
              </Button>
              <Button variant="ghost" icon={analyzing ? <Spinner size={13} /> : <RefreshCw size={13} />} disabled={analyzing} onClick={() => startJob(api.analyze(repo))}>
                {t('overview.reanalyze')}
              </Button>
              <Button variant="ghost" icon={<Settings size={13} />} onClick={() => openTab('settings', repo, t('tab.settings'))}>
                {t('common.settings')}
              </Button>
            </div>
          </div>
          {p?.summary && <p className="mt-3 text-[13px] leading-relaxed text-fg-2">{p.summary}</p>}
        </header>

        {/* 3 指標カード */}
        <section className="mb-6 grid grid-cols-1 gap-4 @xl:grid-cols-3">
          <div className="rounded-lg border border-line bg-ink-1/70 px-4 py-3" title={p ? t('overview.metric.coverageHint') : t('overview.metric.coverageHintEmpty')}>
            <div className="text-[11.5px] text-mute">{t('overview.metric.coverage')}</div>
            <div className="mt-0.5 font-mono text-[24px] font-semibold tracking-tight">{p ? `${p.journeys.filter((j) => j.covered_by).length}/${p.journeys.length}` : '—'}</div>
          </div>
          <div className="rounded-lg border border-line bg-ink-1/70 px-4 py-3" title={t('overview.metric.passingHint')}>
            <div className="text-[11.5px] text-mute">{t('overview.metric.passing')}</div>
            <div className="mt-0.5 font-mono text-[24px] font-semibold tracking-tight" style={{ color: latestByFlow.size && passing === latestByFlow.size ? 'var(--color-pass)' : undefined }}>
              {latestByFlow.size ? `${passing}/${latestByFlow.size}` : '—'}
            </div>
          </div>
          <div className="rounded-lg border border-line bg-ink-1/70 px-4 py-3" title={t('overview.metric.determinismHint')}>
            <div className="text-[11.5px] text-mute">{t('overview.metric.determinism')}</div>
            <div className="mt-0.5 font-mono text-[24px] font-semibold tracking-tight">{allSteps ? `${determinism}%` : '—'}</div>
            {allSteps > 0 && <div className="mt-1.5"><DeterminismBar det={totals.det} cached={totals.cached} ai={totals.act - totals.cached} judge={totals.judge} height={5} /></div>}
          </div>
        </section>

        {/* フロー健全性マトリクス */}
        {flows.length > 0 && (
          <section className="mb-6 overflow-hidden rounded-lg border border-line bg-ink-1/50">
            <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
              <h2 className="text-[13px] font-semibold text-fg">{t('overview.flowHealth')}</h2>
              <span className="font-mono text-[11px] text-mute">{flows.length}</span>
            </div>
            <div className="divide-y divide-line/60">
              {flows.map((f) => {
                const last = latestByFlow.get(f.id);
                const h = f.health;
                return (
                  <div key={f.id} className="flex flex-wrap items-center gap-3 px-4 py-2.5 transition-colors hover:bg-ink-2/60">
                    <button type="button" onClick={() => openTab('flow', f.id, f.flow?.title ?? f.id)} className="flex min-w-0 flex-1 items-center gap-2.5 text-left">
                      {last?.status === 'passed' ? <CheckCircle2 size={14} className="shrink-0 text-pass" />
                        : last?.status === 'failed' || last?.status === 'error' ? <CircleAlert size={14} className="shrink-0 text-fail" />
                          : <CircleDashed size={14} className="shrink-0 text-mute" />}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-[13px] font-medium text-fg">{f.flow?.title ?? f.id}</span>
                          {(f.flow?.tags ?? []).slice(0, 3).map((tg) => (
                            <span key={tg} className="rounded bg-ink-3 px-1.5 py-px font-mono text-[10px] text-fg-2">#{tg}</span>
                          ))}
                        </div>
                        <div className="font-mono text-[11px] text-mute">{f.id}</div>
                      </div>
                    </button>
                    {h && (
                      <div className="flex w-28 shrink-0 items-center gap-2">
                        <div className="flex-1"><DeterminismBar det={h.deterministic_steps} cached={h.act_cached} ai={h.act_steps - h.act_cached} judge={h.assert_steps} height={4} /></div>
                        <span className="w-8 text-right font-mono text-[11px] text-fg-2">{h.determinism}%</span>
                      </div>
                    )}
                    <div className="w-28 shrink-0 text-right text-[11.5px] text-mute">
                      {last ? (
                        <button type="button" onClick={() => openTab('run', last.id, t('tab.run', { id: last.flow_id }))} className="hover:text-steel">
                          {fmtMs(last.duration_ms)} · {fmtAgo(last.started_at)}
                        </button>
                      ) : t('overview.neverRun')}
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <Button size="sm" variant="subtle" icon={<Play size={11} />} onClick={() => runFlow(f.id)}>{t('common.run')}</Button>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        <div className="grid grid-cols-1 gap-6 @4xl:grid-cols-[1.25fr_1fr]">
          <div className="space-y-6">
            {/* 未カバーの重要ジャーニー */}
            {uncoveredHigh.length > 0 && (
              <section className="rounded-lg border border-line bg-ink-1/50 p-4">
                <div className="mb-3 flex items-center justify-between">
                  <h2 className="text-[13px] font-semibold text-fg">{t('overview.uncoveredPriority')}</h2>
                  <button type="button" onClick={() => setState({ activity: 'coverage', sidebar: true })} className="text-[11.5px] text-steel hover:underline">
                    {t('overview.viewAllCoverage')}
                  </button>
                </div>
                <ul className="space-y-2">
                  {uncoveredHigh.map((j) => (
                    <li key={j.id} className="flex items-start gap-3 rounded-md border border-line/70 bg-ink-0/60 p-2.5">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="text-[12.5px] font-semibold text-fg">{j.title}</span>
                          <Pill color={j.priority === 'high' ? 'var(--color-fail)' : 'var(--color-ember)'}>
                            {j.priority === 'high' ? t('priority.high') : j.priority === 'medium' ? t('priority.medium') : t('priority.low')}
                          </Pill>
                        </div>
                        <p className="mt-0.5 line-clamp-2 text-[11.5px] text-mute">{j.rationale}</p>
                      </div>
                      <Button size="sm" variant="subtle" disabled={generating.has(j.id)}
                        icon={generating.has(j.id) ? <Spinner size={11} /> : <Sparkles size={11} className="text-ember" />}
                        onClick={() => startJob(api.generate({ repo, journey_id: j.id, review: true }))}>
                        {generating.has(j.id) ? t('sidebar.generating') : t('sidebar.generateTest')}
                      </Button>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {/* 折りたたみ可能な導入チェックリスト */}
            <section className="rounded-lg border border-line bg-ink-1/50">
              <button type="button" onClick={() => setShowSetup(!showSetup)}
                className="flex w-full items-center justify-between px-4 py-2.5 text-left text-[13px] font-semibold text-fg-2 hover:bg-ink-2/50">
                <span className="flex items-center gap-2">
                  <ChevronDown size={14} className={`transition-transform ${showSetup ? '' : '-rotate-90'}`} />
                  {t('overview.setupProgress', { done: doneCount, total: steps.length })}
                </span>
                <span className={`font-mono text-[11px] ${doneCount === steps.length ? 'text-pass' : 'text-mute'}`}>
                  {Math.round((doneCount / steps.length) * 100)}%
                </span>
              </button>
              {showSetup && (
                <ol className="space-y-0 border-t border-line px-4 pt-4 pb-1">
                  {steps.map((s, i) => (
                    <li key={i} className="relative flex gap-3 pb-4">
                      {i < steps.length - 1 && <span className="absolute top-6 left-[11px] h-[calc(100%-20px)] w-px bg-line" />}
                      <span className={`relative z-10 flex h-6 w-6 shrink-0 items-center justify-center rounded-full font-mono text-[11px] ${s.done ? 'bg-pass/15 text-pass' : 'bg-ink-3 text-fg-2'}`}>
                        {s.done ? <Check size={13} /> : i + 1}
                      </span>
                      <div className="min-w-0 flex-1 pt-0.5">
                        <div className="flex items-start justify-between gap-3">
                          <div className={`text-[13px] font-semibold ${s.done ? 'text-fg-2' : 'text-fg'}`}>{s.title}</div>
                          {!s.done && s.action}
                        </div>
                        <div className="mt-0.5 text-[12px] leading-relaxed text-mute">{s.body}</div>
                      </div>
                    </li>
                  ))}
                </ol>
              )}
            </section>
          </div>

          <aside className="space-y-5">
            <section className="rounded-lg border border-line bg-ink-1/50 p-4">
              <h2 className="mb-2 flex items-center gap-1.5 text-[13px] font-semibold text-fg-2"><ScanSearch size={14} />{t('overview.staticScan')}</h2>
              {scan ? (
                <dl className="grid grid-cols-[90px_1fr] gap-x-3 gap-y-1.5 text-[12px]">
                  <dt className="text-mute">{t('overview.scan.frameworks')}</dt><dd>{scan.frameworks.join(', ') || t('common.unknown')}</dd>
                  <dt className="text-mute">{t('overview.scan.files')}</dt><dd>{scan.file_count.toLocaleString()} ({Object.entries(scan.languages).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k]) => k).join(', ')})</dd>
                  <dt className="text-mute">{t('overview.scan.routes')}</dt><dd>{t('overview.scan.routesCount', { n: scan.routes.length })} <span className="font-mono text-mute">{scan.routes.slice(0, 5).map((r) => r.path).join(' ')}</span></dd>
                  <dt className="text-mute">{t('overview.scan.start')}</dt><dd className="font-mono">{scan.dev_commands.join(' / ') || t('common.none')}</dd>
                  <dt className="text-mute">{t('overview.scan.tests')}</dt><dd>{scan.test_tools.join(', ') || t('common.none')}{scan.existing_tests.length ? t('overview.scan.e2eCount', { n: scan.existing_tests.length }) : ''}</dd>
                </dl>
              ) : <Spinner className="text-mute" />}
            </section>

            <section className="rounded-lg border border-line bg-ink-1/50 p-4">
              <h2 className="mb-2 flex items-center gap-1.5 text-[13px] font-semibold text-fg-2"><Terminal size={14} />{t('overview.recentRuns')}</h2>
              {runs.length === 0 ? <p className="text-[12px] text-mute">{t('overview.noRuns')}</p> : (
                <ul className="space-y-1">
                  {runs.slice(0, 8).map((r) => (
                    <li key={r.id}>
                      <button type="button" onClick={() => openTab('run', r.id, t('tab.run', { id: r.flow_id }))} className="flex w-full items-center gap-2 rounded px-1.5 py-1 text-left text-[12px] hover:bg-ink-2">
                        <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: STATUS_COLOR[r.status] }} />
                        <span className="min-w-0 flex-1 truncate">{r.flow_title}</span>
                        {r.strict_cache && <ShieldCheck size={11} className="text-steel" />}
                        <span className="shrink-0 font-mono text-[11px] text-mute">{fmtMs(r.duration_ms)}</span>
                        <span className="w-16 shrink-0 text-right text-[11px] text-mute">{fmtAgo(r.started_at)}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {p && p.risks.length > 0 && (
              <section className="rounded-lg border border-line bg-ink-1/50 p-4">
                <h2 className="mb-2 text-[13px] font-semibold text-fg-2">{t('overview.risks')}</h2>
                <ul className="list-disc space-y-1 pl-4 text-[12px] text-mute">{p.risks.map((r, i) => <li key={i}>{r}</li>)}</ul>
              </section>
            )}
          </aside>
        </div>
      </div>
    </div>
  );
}
