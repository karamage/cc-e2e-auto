// リポジトリのダッシュボード: 導入の手順、AI 解析の要約、静的スキャン、最近の実行。
import { useEffect, useState } from 'react';
import { Check, GitBranch, Play, ScanSearch, ShieldCheck, Sparkles, Terminal } from 'lucide-react';
import { api } from '../lib/api';
import { startJob } from '../lib/actions';
import { useI18n } from '../lib/i18n';
import { openTab, setState, useStore } from '../lib/store';
import type { RepoScan, RunSummary, RuntimeInfo } from '../lib/types';
import { STATUS_COLOR, fmtAgo, fmtMs } from '../lib/steps';
import { Button, DeterminismBar, Spinner } from './ui';

export function Overview() {
  const { lang, t } = useI18n();
  const repo = useStore((s) => s.repo)!;
  const ws = useStore((s) => s.ws);
  const jobs = useStore((s) => s.jobs);
  const [scan, setScan] = useState<RepoScan | null>(null);
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [rt, setRt] = useState<RuntimeInfo | null>(null);

  useEffect(() => {
    api.scan(repo).then(setScan).catch(() => {});
    api.runtime().then(setRt).catch(() => {});
  }, [repo, lang]);
  useEffect(() => {
    api.runs(repo).then(setRuns).catch(() => {});
  }, [repo, ws]);
  useEffect(() => {
    // ランタイム導入ジョブの完了で状態を取り直す
    if (!jobs.some((j) => j.kind === 'setup' && j.status === 'running')) api.runtime().then(setRt).catch(() => {});
  }, [jobs]);

  if (!ws) return null;
  const p = ws.profile;
  const analyzing = jobs.some((j) => j.kind === 'analyze' && j.repo === repo && j.status === 'running');
  const installing = jobs.some((j) => j.kind === 'setup' && j.status === 'running');
  const flows = ws.flows;
  const healths = flows.map((f) => f.health).filter(Boolean) as NonNullable<(typeof flows)[0]['health']>[];
  const sum = (k: 'deterministic_steps' | 'act_cached' | 'act_steps' | 'assert_steps') => healths.reduce((a, h) => a + h[k], 0);
  const totals = { det: sum('deterministic_steps'), cached: sum('act_cached'), act: sum('act_steps'), judge: sum('assert_steps') };
  const allSteps = totals.det + totals.act + totals.judge;
  const determinism = allSteps ? Math.round(((totals.det + totals.cached) / allSteps) * 100) : 0;
  const latestByFlow = new Map<string, RunSummary>();
  for (const r of runs) if (!latestByFlow.has(r.flow_id)) latestByFlow.set(r.flow_id, r);
  const passing = [...latestByFlow.values()].filter((r) => r.status === 'passed').length;
  const hasStart = !!(ws.config.base_url || ws.config.start || p?.start);
  const strictReady = flows.length > 0 && totals.act === totals.cached && totals.judge === 0;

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

  return (
    <div className="@container h-full overflow-auto">
      <div className="mx-auto max-w-5xl px-8 py-8">
        <header className="mb-8">
          <h1 className="text-[22px] font-semibold tracking-tight">{ws.repo_name}</h1>
          <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-mute">
            <span className="font-mono">{ws.repo_root}</span>
            {scan?.git.branch && <span className="flex items-center gap-1"><GitBranch size={12} />{scan.git.branch}{scan.git.head ? ` @ ${scan.git.head}` : ''}{scan.git.dirty ? t('overview.dirty') : ''}</span>}
            {scan?.git.remote && <span className="truncate">{scan.git.remote}</span>}
          </div>
          {p?.summary && <p className="mt-3 max-w-3xl text-[13.5px] leading-relaxed text-fg-2">{p.summary}</p>}
        </header>

        <section className="mb-8 grid grid-cols-1 gap-6 @2xl:grid-cols-3">
          <Metric label={t('overview.metric.coverage')} value={p ? `${p.journeys.filter((j) => j.covered_by).length}/${p.journeys.length}` : '—'} hint={p ? t('overview.metric.coverageHint') : t('overview.metric.coverageHintEmpty')} />
          <Metric label={t('overview.metric.passing')} value={latestByFlow.size ? `${passing}/${latestByFlow.size}` : '—'} hint={t('overview.metric.passingHint')} />
          <div>
            <Metric label={t('overview.metric.determinism')} value={allSteps ? `${determinism}%` : '—'} hint={t('overview.metric.determinismHint')} />
            {allSteps > 0 && <div className="mt-2"><DeterminismBar det={totals.det} cached={totals.cached} ai={totals.act - totals.cached} judge={totals.judge} height={6} /></div>}
          </div>
        </section>

        <div className="grid grid-cols-1 gap-8 @4xl:grid-cols-[1.3fr_1fr]">
          <section>
            <h2 className="mb-3 text-[13px] font-semibold text-fg-2">{t('overview.gettingStarted')}</h2>
            <ol className="space-y-0">
              {steps.map((s, i) => (
                <li key={i} className="relative flex gap-3 pb-5">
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
          </section>

          <aside className="space-y-6">
            <section>
              <h2 className="mb-2 flex items-center gap-1.5 text-[13px] font-semibold text-fg-2"><ScanSearch size={14} />{t('overview.staticScan')}</h2>
              {scan ? (
                <dl className="grid grid-cols-[96px_1fr] gap-x-3 gap-y-1.5 text-[12px]">
                  <dt className="text-mute">{t('overview.scan.frameworks')}</dt><dd>{scan.frameworks.join(', ') || t('common.unknown')}</dd>
                  <dt className="text-mute">{t('overview.scan.files')}</dt><dd>{scan.file_count.toLocaleString()} ({Object.entries(scan.languages).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k]) => k).join(', ')})</dd>
                  <dt className="text-mute">{t('overview.scan.routes')}</dt><dd>{t('overview.scan.routesCount', { n: scan.routes.length })} <span className="font-mono text-mute">{scan.routes.slice(0, 5).map((r) => r.path).join(' ')}</span></dd>
                  <dt className="text-mute">{t('overview.scan.start')}</dt><dd className="font-mono">{scan.dev_commands.join(' / ') || t('common.none')}</dd>
                  <dt className="text-mute">{t('overview.scan.tests')}</dt><dd>{scan.test_tools.join(', ') || t('common.none')}{scan.existing_tests.length ? t('overview.scan.e2eCount', { n: scan.existing_tests.length }) : ''}</dd>
                </dl>
              ) : <Spinner className="text-mute" />}
            </section>

            <section>
              <h2 className="mb-2 flex items-center gap-1.5 text-[13px] font-semibold text-fg-2"><Terminal size={14} />{t('overview.recentRuns')}</h2>
              {runs.length === 0 ? <p className="text-[12px] text-mute">{t('overview.noRuns')}</p> : (
                <ul className="space-y-1">
                  {runs.slice(0, 8).map((r) => (
                    <li key={r.id}>
                      <button type="button" onClick={() => openTab('run', r.id, t('tab.run', { id: r.flow_id }))} className="flex w-full items-center gap-2 rounded px-1 py-0.5 text-left text-[12px] hover:bg-ink-2">
                        <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: STATUS_COLOR[r.status] }} />
                        <span className="min-w-0 flex-1 truncate">{r.flow_title}</span>
                        {r.strict_cache && <ShieldCheck size={11} className="text-steel" />}
                        <span className="shrink-0 text-mute">{fmtMs(r.duration_ms)}</span>
                        <span className="w-16 shrink-0 text-right text-mute">{fmtAgo(r.started_at)}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {p && p.risks.length > 0 && (
              <section>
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

function Metric({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <div title={hint}>
      <div className="text-[12px] text-mute">{label}</div>
      <div className="mt-0.5 font-mono text-[26px] font-semibold tracking-tight text-fg">{value}</div>
    </div>
  );
}
