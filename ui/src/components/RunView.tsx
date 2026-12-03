// 実行レポート: フィルムストリップ・ステップごとの結果・キャッシュ統計・コンソール・AI トリアージ。
import { useEffect, useState } from 'react';
import { Bug, Play, RotateCcw, ShieldCheck, Sparkles, TerminalSquare } from 'lucide-react';
import { api } from '../lib/api';
import { runFlow, startJob } from '../lib/actions';
import { openTab, useStore } from '../lib/store';
import type { RunReport } from '../lib/types';
import { KEYWORD_LABEL, SOURCE_COLOR, SOURCE_LABEL, STATUS_COLOR, describeStep, fmtMs } from '../lib/steps';
import { Button, Pill, Spinner } from './ui';
import { TriageView } from './AiPanel';

export function RunView({ runId }: { runId: string }) {
  const repo = useStore((s) => s.repo)!;
  const jobs = useStore((s) => s.jobs);
  const [report, setReport] = useState<RunReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const triaging = jobs.some((j) => j.kind === 'triage' && j.status === 'running' && j.result?.run_id === runId) ||
    jobs.some((j) => j.kind === 'triage' && j.status === 'running' && j.flow_id === report?.flow_id);

  const load = () => api.report(repo, runId).then(setReport).catch((e) => setError(String(e.message)));
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repo, runId]);
  useEffect(() => {
    if (!triaging && report && !report.triage) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [triaging]);

  if (error) return <div className="p-6 text-fail">{error}</div>;
  if (!report) return <div className="p-6"><Spinner className="text-mute" /></div>;

  const base = report.artifact_base ?? '';
  const cost = report.ai_calls.reduce((a, c) => a + (c.cost_usd ?? 0), 0);
  const c = report.cache;
  const shots = report.steps.filter((s) => s.screenshot);
  const sel = selected !== null ? report.steps[selected] : report.steps.find((s) => s.status === 'failed') ?? shots.at(-1);
  const statusLabel = { passed: '成功', failed: '失敗', error: 'エラー', cancelled: '中止', running: '実行中', queued: '待機' }[report.status];

  return (
    <div className="@container h-full overflow-auto">
      <div className="mx-auto max-w-6xl px-6 py-6">
        <header className="flex flex-wrap items-start gap-4">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="rounded px-2 py-0.5 text-[12px] font-semibold" style={{ color: STATUS_COLOR[report.status], background: `color-mix(in srgb, ${STATUS_COLOR[report.status]} 14%, transparent)` }}>{statusLabel}</span>
              <h1 className="truncate text-[18px] font-semibold">{report.flow_title}</h1>
            </div>
            <div className="mt-1 text-[12px] text-mute">
              {new Date(report.started_at).toLocaleString('ja-JP')}　{fmtMs(report.duration_ms)}　{report.base_url}
              {report.strict_cache && <span className="ml-2 inline-flex items-center gap-1 text-steel"><ShieldCheck size={11} />strict</span>}
            </div>
          </div>
          <div className="flex gap-2">
            <Button variant="ghost" onClick={() => openTab('flow', report.flow_id, report.flow_title)}>フローを開く</Button>
            <Button variant="subtle" icon={<RotateCcw size={13} />} onClick={() => runFlow(report.flow_id)}>もう一度実行</Button>
          </div>
        </header>

        <section className="mt-5 grid grid-cols-2 gap-x-8 gap-y-3 border-y border-line py-4 @3xl:grid-cols-5">
          <Stat label="ステップ" value={`${report.steps.filter((s) => s.status === 'passed').length}/${report.steps.length}`} />
          <Stat label="キャッシュ再生" value={c.replayed} color="var(--color-tide)" hint="記録をモデル無しで再生した act" />
          <Stat label="AI に引き継ぎ" value={c.handed_off} color="#ff9a5a" hint="記録が画面と合わず AI が続きを解決した act（自己修復）" />
          <Stat label="新しく記録" value={c.saved} color="var(--color-ember)" hint="今回 AI が解決し、検証が通ったので保存した act" />
          <Stat label="AI 呼び出し" value={`${report.ai_calls.length}${cost ? ` / $${cost.toFixed(3)}` : ''}`} color="var(--color-orchid)" />
        </section>

        {report.error && <div className="mt-4 rounded-md bg-fail-dim/60 p-3 text-[12.5px] whitespace-pre-wrap text-[#ffb3b3]">{report.error}</div>}

        {report.triage ? <div className="mt-4"><TriageView triage={report.triage} /></div> : report.status === 'failed' && (
              <div className="mt-4 rounded-lg border border-line bg-ink-1 p-3">
                <div className="flex items-center gap-2 text-[13px] font-semibold"><Bug size={14} className="text-ember" />失敗の切り分け</div>
                <p className="mt-1 text-[12px] text-mute">claude がスクリーンショット・アクセシビリティツリー・コンソール・ソースを見て、テストの不備かアプリの不具合かを判定し、直し方を出します。</p>
                <Button className="mt-2" size="sm" variant="ember" disabled={triaging} icon={triaging ? <Spinner size={12} /> : <Sparkles size={12} />}
                  onClick={() => startJob(api.triage(repo, report.id))}>{triaging ? '切り分け中' : 'AI で切り分ける'}</Button>
              </div>
            )}

        {/* フィルムストリップ: ステップごとの画面を時系列に並べる */}
        {shots.length > 0 && (
          <section className="mt-5">
            <div className="flex gap-2 overflow-x-auto pb-2">
              {shots.map((s) => (
                <button key={s.index} type="button" onClick={() => setSelected(s.index)}
                  className={`shrink-0 overflow-hidden rounded-md border-2 transition-colors ${sel?.index === s.index ? 'border-steel' : 'border-transparent hover:border-line-strong'}`}>
                  <div className="relative">
                    <img src={`${base}/${s.screenshot}`} alt={`ステップ ${s.index + 1}`} className="h-[72px] w-[115px] object-cover object-top" loading="lazy" />
                    <span className="absolute bottom-0 left-0 flex items-center gap-1 rounded-tr bg-ink-0/85 px-1 font-mono text-[10px]">
                      <span className="h-1.5 w-1.5 rounded-full" style={{ background: STATUS_COLOR[s.status] }} />{s.index + 1}
                    </span>
                  </div>
                </button>
              ))}
            </div>
          </section>
        )}

        <div className="mt-4 grid grid-cols-1 gap-6 @4xl:grid-cols-[1fr_1.1fr]">
          <section>
            <ol className="space-y-px">
              {report.steps.map((s) => (
                <li key={s.index}>
                  <button type="button" onClick={() => setSelected(s.index)}
                    className={`flex w-full items-start gap-2 rounded px-2 py-1.5 text-left hover:bg-ink-2 ${sel?.index === s.index ? 'bg-ink-2' : ''}`}>
                    <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full" style={{ background: STATUS_COLOR[s.status] }} />
                    <span className="w-5 shrink-0 text-right font-mono text-[11px] text-mute">{s.index + 1}</span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5">
                        <span className="text-[11.5px] font-semibold text-fg-2">{KEYWORD_LABEL[s.keyword] ?? s.keyword}</span>
                        {s.status !== 'skipped' && s.status !== 'pending' && <Pill color={SOURCE_COLOR[s.source]}>{SOURCE_LABEL[s.source]}</Pill>}
                      </span>
                      <span className={`block truncate text-[12.5px] ${s.status === 'skipped' ? 'text-mute' : 'text-fg'}`}>{s.label}</span>
                    </span>
                    <span className="shrink-0 font-mono text-[11px] text-mute">{s.duration_ms ? fmtMs(s.duration_ms) : ''}</span>
                  </button>
                </li>
              ))}
            </ol>

            {report.console_errors.length > 0 && (
              <details className="mt-4 rounded-md border border-line p-2" open={report.status !== 'passed'}>
                <summary className="flex cursor-pointer items-center gap-1.5 text-[12px] text-fg-2"><TerminalSquare size={13} />ブラウザのコンソール {report.console_errors.length}</summary>
                <ul className="mt-1 max-h-48 space-y-0.5 overflow-auto font-mono text-[11.5px]">
                  {report.console_errors.map((e, i) => <li key={i} className={e.level === 'warning' ? 'text-ember' : 'text-[#ffb3b3]'}>[{e.level}] {e.text}</li>)}
                </ul>
              </details>
            )}
          </section>

          <section className="space-y-4">
            {sel && (
              <div className="rounded-lg border border-line bg-ink-1">
                {sel.screenshot && <img src={`${base}/${sel.screenshot}`} alt="" className="w-full rounded-t-lg border-b border-line" />}
                <div className="p-3 text-[12.5px]">
                  <div className="font-semibold">{sel.index + 1}. {sel.label}</div>
                  {sel.url && <div className="mt-0.5 truncate font-mono text-[11px] text-mute">{sel.url}</div>}
                  {sel.error && <div className="mt-2 rounded bg-fail-dim/60 p-2 font-mono text-[11.5px] whitespace-pre-wrap text-[#ffb3b3]">{sel.error}</div>}
                  {sel.ai_reason && <p className="mt-2 text-fg-2"><Sparkles size={11} className="mr-1 inline text-ember" />{sel.ai_reason}</p>}
                  {sel.resolved.length > 0 && (
                    <ul className="mt-2 space-y-0.5 border-l border-line pl-2">
                      {sel.resolved.map((x, k) => <li key={k} className="font-mono text-[11.5px] text-fg-2"><span className="text-steel">{KEYWORD_LABEL[x.kind]}</span> {describeStep(x)}</li>)}
                    </ul>
                  )}
                </div>
              </div>
            )}

            {report.ai_calls.length > 0 && (
              <details className="rounded-md border border-line p-2 text-[12px]">
                <summary className="cursor-pointer text-fg-2">AI 呼び出し {report.ai_calls.length}</summary>
                <ul className="mt-1 space-y-0.5 text-mute">
                  {report.ai_calls.map((a, i) => <li key={i} className="flex justify-between"><span>{a.purpose === 'act' ? 'act の解決' : 'assert の判定'}（{a.model ?? '既定'}）</span><span className="font-mono">{fmtMs(a.duration_ms)}{a.cost_usd ? ` $${a.cost_usd.toFixed(4)}` : ''}</span></li>)}
                </ul>
              </details>
            )}
            {report.status === 'passed' && c.handed_off > 0 && (
              <p className="flex items-start gap-1.5 text-[12px] text-[#ffb98a]"><Play size={12} className="mt-0.5" />画面の変更で記録が合わなくなった act を AI が自己修復しました。新しい記録は保存済みです。</p>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

function Stat({ label, value, color, hint }: { label: string; value: React.ReactNode; color?: string; hint?: string }) {
  return (
    <div title={hint}>
      <div className="text-[11.5px] text-mute">{label}</div>
      <div className="font-mono text-[18px] font-semibold" style={{ color }}>{value}</div>
    </div>
  );
}
