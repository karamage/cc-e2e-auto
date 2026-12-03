// サイドバー: フロー一覧（検索・タグ/状態フィルタ・複製）・カバレッジ・実行履歴・AI 作業。
import { useMemo, useState } from 'react';
import {
  CheckCircle2, CircleAlert, CircleDashed, Copy, FilePlus2, FileWarning, Pencil, Play, PlayCircle, Plus, RefreshCw,
  ScanSearch, Search, ShieldCheck, Sparkles, Trash2, X,
} from 'lucide-react';
import { api } from '../lib/api';
import { deleteFlow, duplicateFlow, renameFlow, runFlow, startJob } from '../lib/actions';
import { useI18n } from '../lib/i18n';
import { openTab, setState, toast, useStore } from '../lib/store';
import type { Journey } from '../lib/types';
import { STATUS_COLOR, fmtAgo, fmtMs } from '../lib/steps';
import { Button, DeterminismBar, Empty, IconButton, Pill, SectionTitle, Spinner } from './ui';
import { JobIcon } from './AiPanel';

export function Sidebar() {
  const activity = useStore((s) => s.activity);
  return (
    <div className="flex h-full min-h-0 flex-col bg-ink-1">
      {activity === 'explorer' && <Explorer />}
      {activity === 'coverage' && <Coverage />}
      {activity === 'runs' && <RunsList />}
      {activity === 'jobs' && <JobsList />}
    </div>
  );
}

function Explorer() {
  const { t } = useI18n();
  const ws = useStore((s) => s.ws);
  const repo = useStore((s) => s.repo)!;
  const activeTab = useStore((s) => s.activeTab);
  const drafts = useStore((s) => s.drafts);
  const live = useStore((s) => s.live);
  const latest = useStore((s) => s.latestRunByFlow);
  const runs = useStore((s) => s.runs);
  const [creating, setCreating] = useState(false);
  const [newId, setNewId] = useState('');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | 'failed' | 'uncached'>('all');
  const [tagFilter, setTagFilter] = useState<string | null>(null);
  const [ctx, setCtx] = useState<{ id: string; x: number; y: number } | null>(null);
  const flows = useMemo(() => ws?.flows ?? [], [ws?.flows]);

  const allTags = useMemo(() => {
    const s = new Set<string>();
    for (const f of flows) for (const tg of f.flow?.tags ?? []) s.add(tg);
    return [...s].sort();
  }, [flows]);

  const statusOf = (id: string) => {
    const liveRun = latest[id] ? live[latest[id]] : undefined;
    const last = runs.find((r) => r.flow_id === id);
    return liveRun && (liveRun.status === 'running' || liveRun.status === 'queued') ? 'running' : liveRun?.status ?? last?.status;
  };

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return flows.filter((f) => {
      if (q) {
        const hay = `${f.id} ${f.flow?.title ?? ''} ${(f.flow?.tags ?? []).join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (tagFilter && !(f.flow?.tags ?? []).includes(tagFilter)) return false;
      if (filter === 'failed') {
        const st = statusOf(f.id);
        if (st !== 'failed' && st !== 'error' && !f.parse_error) return false;
      }
      if (filter === 'uncached') {
        const h = f.health;
        if (!h || (h.act_steps === h.act_cached && h.assert_steps === 0)) return false;
      }
      return true;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flows, query, filter, tagFilter, live, latest, runs]);

  const createBlank = async () => {
    const id = newId.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '');
    if (!id) return;
    const text = `title: ${id}\ndescription: ''\ntags: []\n\nsteps:\n  - open: /\n${t('sidebar.blankComment1')}\n${t('sidebar.blankComment2')}\n  - expect: { role: heading }\n`;
    try {
      await api.saveFlow(repo, id, text);
      setCreating(false);
      setNewId('');
      openTab('flow', id, id);
    } catch (e) {
      toast(String((e as Error).message), 'error');
    }
  };

  return (
    <>
      <SectionTitle right={
        <div className="flex gap-0.5">
          <IconButton icon={<PlayCircle size={14} />} title={t('sidebar.runAll')} onClick={() => startJob(api.runBatch(repo, []), false).then(() => setState({ bottom: true }))} disabled={!flows.length} />
          <IconButton icon={<ShieldCheck size={14} />} title={t('sidebar.runAllStrict')} onClick={() => startJob(api.runBatch(repo, [], true), false).then(() => setState({ bottom: true }))} disabled={!flows.length} />
          <IconButton icon={<Plus size={14} />} title={t('sidebar.newBlankFlow')} onClick={() => setCreating(true)} />
        </div>
      }>{t('sidebar.flows')} <span className="ml-1 font-mono text-[11px] font-normal text-mute">{flows.length}</span></SectionTitle>

      {flows.length > 0 && (
        <div className="shrink-0 space-y-1.5 border-b border-line px-2.5 pb-2">
          <div className="flex items-center gap-1.5 rounded-md border border-line bg-ink-0 px-2 py-1 focus-within:border-steel">
            <Search size={12} className="shrink-0 text-mute" />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('sidebar.filterPlaceholder')}
              className="min-w-0 flex-1 bg-transparent text-[12px] outline-none placeholder:text-mute" />
            {query && (
              <button type="button" onClick={() => setQuery('')} className="text-mute hover:text-fg"><X size={11} /></button>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1">
            {(['all', 'failed', 'uncached'] as const).map((k) => (
              <button key={k} type="button" onClick={() => setFilter(k)}
                className={`rounded px-1.5 py-0.5 text-[10.5px] transition-colors ${filter === k ? 'bg-ink-3 text-fg' : 'text-mute hover:text-fg-2'}`}>
                {k === 'all' ? t('sidebar.filterAll') : k === 'failed' ? t('sidebar.filterFailed') : t('sidebar.filterUncached')}
              </button>
            ))}
            {allTags.slice(0, 5).map((tg) => (
              <button key={tg} type="button" onClick={() => setTagFilter(tagFilter === tg ? null : tg)}
                className={`rounded px-1.5 py-0.5 font-mono text-[10px] transition-colors ${tagFilter === tg ? 'bg-steel-dim text-steel' : 'text-mute hover:bg-ink-2 hover:text-fg-2'}`}>
                #{tg}
              </button>
            ))}
          </div>
        </div>
      )}

      {creating && (
        <form className="border-b border-line px-3 py-2" onSubmit={(e) => { e.preventDefault(); createBlank(); }}>
          <input autoFocus value={newId} onChange={(e) => setNewId(e.target.value)} onBlur={() => !newId && setCreating(false)}
            placeholder={t('sidebar.newFlowPlaceholder')} className="w-full rounded border border-line-strong bg-ink-0 px-2 py-1 font-mono text-[12px] outline-none focus:border-steel" />
        </form>
      )}

      <div className="min-h-0 flex-1 overflow-auto py-1">
        {flows.length === 0 && !creating && (
          <Empty icon={<FilePlus2 size={22} />} title={t('sidebar.noFlows')}
            action={<Button variant="ember" icon={<Sparkles size={13} />} onClick={() => setState({ activity: 'coverage' })}>{t('sidebar.createWithAi')}</Button>}>
            {t('sidebar.noFlowsBody')}
          </Empty>
        )}
        {flows.length > 0 && filtered.length === 0 && (
          <div className="px-3 py-6 text-center text-[12px] text-mute">{t('sidebar.noMatchingFlows')}</div>
        )}
        {filtered.map((f) => {
          const key = `flow:${f.id}`;
          const status = statusOf(f.id);
          const h = f.health;
          const dirty = drafts[f.id] !== undefined && drafts[f.id] !== f.text;
          return (
            <div key={f.id} role="button" tabIndex={0} onClick={() => openTab('flow', f.id, f.flow?.title ?? f.id)}
              onDoubleClick={() => runFlow(f.id)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') openTab('flow', f.id, f.flow?.title ?? f.id);
                if (e.key === 'Delete' || (e.key === 'Backspace' && e.metaKey)) deleteFlow(f.id);
                if (e.key === 'F2') renameFlow(f.id);
              }}
              onContextMenu={(e) => { e.preventDefault(); setCtx({ id: f.id, x: e.clientX, y: e.clientY }); }}
              className={`group relative flex w-full cursor-pointer flex-col gap-1 border-l-2 px-3 py-1.5 text-left outline-none hover:bg-ink-2 focus-visible:bg-ink-2 ${activeTab === key ? 'border-steel bg-ink-2' : 'border-transparent'}`}>
              <div className="absolute top-1 right-1.5 hidden items-center gap-0.5 rounded bg-ink-2/95 px-0.5 shadow-sm group-hover:flex group-focus-within:flex">
                <RowAction title={t('common.run')} onClick={() => runFlow(f.id)}><Play size={12} /></RowAction>
                <RowAction title={t('sidebar.renameShortcut')} onClick={() => renameFlow(f.id)}><Pencil size={12} /></RowAction>
                <RowAction title={t('sidebar.deleteShortcut')} danger onClick={() => deleteFlow(f.id)}><Trash2 size={12} /></RowAction>
              </div>
              <div className="flex items-center gap-2">
                {status === 'running' ? <Spinner size={12} className="shrink-0 text-ember" /> : status === 'passed' ? <CheckCircle2 size={12} className="shrink-0 text-pass" /> : status === 'failed' || status === 'error' ? <CircleAlert size={12} className="shrink-0 text-fail" /> : f.parse_error ? <FileWarning size={12} className="shrink-0 text-fail" /> : <CircleDashed size={12} className="shrink-0 text-mute" />}
                <span className="min-w-0 flex-1 truncate text-[12.5px]">{f.flow?.title ?? f.id}</span>
                {dirty && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-ember" title={t('common.unsaved')} />}
                {h && h.diagnostics.some((d) => d.severity === 'error') && <span className="shrink-0 text-[10px] text-fail">{t('common.error')}</span>}
              </div>
              {h ? (
                <div className="flex items-center gap-2 pl-5">
                  <div className="w-14 shrink-0"><DeterminismBar det={h.deterministic_steps} cached={h.act_cached} ai={h.act_steps - h.act_cached} judge={h.assert_steps} height={3} /></div>
                  <span className="shrink-0 font-mono text-[10.5px] text-mute">{h.determinism}%</span>
                  <span className="truncate font-mono text-[10.5px] text-mute">{f.id}</span>
                </div>
              ) : <span className="pl-5 font-mono text-[10.5px] text-fail">{t('sidebar.yamlError')}</span>}
            </div>
          );
        })}
      </div>
      {ctx && <FlowContextMenu {...ctx} onClose={() => setCtx(null)} />}
    </>
  );
}

function RowAction({ title, onClick, danger, children }: { title: string; onClick: () => void; danger?: boolean; children: React.ReactNode }) {
  return (
    <button type="button" title={title} aria-label={title} onClick={(e) => { e.stopPropagation(); onClick(); }}
      onDoubleClick={(e) => e.stopPropagation()}
      className={`flex h-5 w-5 items-center justify-center rounded text-mute hover:bg-ink-3 ${danger ? 'hover:text-fail' : 'hover:text-fg'}`}>
      {children}
    </button>
  );
}

function FlowContextMenu({ id, x, y, onClose }: { id: string; x: number; y: number; onClose: () => void }) {
  const { t } = useI18n();
  const title = useStore((s) => s.ws?.flows.find((f) => f.id === id)?.flow?.title ?? id);
  const item = (icon: React.ReactNode, label: string, hint: string, fn: () => void, danger = false) => (
    <button type="button" onClick={() => { onClose(); fn(); }}
      className={`flex w-full items-center gap-2 rounded px-2 py-1 text-left text-[12.5px] hover:bg-ink-3 ${danger ? 'text-fail' : ''}`}>
      {icon}<span className="flex-1">{label}</span><span className="text-[11px] text-mute">{hint}</span>
    </button>
  );
  return (
    <>
      <div className="fixed inset-0 z-40" onMouseDown={onClose} onContextMenu={(e) => { e.preventDefault(); onClose(); }} />
      <div role="menu" className="fixed z-50 w-56 rounded-lg border border-line-strong bg-ink-2 p-1 shadow-2xl shadow-black/40"
        style={{ left: Math.min(x, window.innerWidth - 232), top: Math.min(y, window.innerHeight - 210) }}>
        {item(<Play size={13} />, t('common.open'), 'Enter', () => openTab('flow', id, title))}
        {item(<PlayCircle size={13} className="text-pass" />, t('common.run'), t('sidebar.doubleClick'), () => runFlow(id))}
        {item(<ShieldCheck size={13} className="text-steel" />, t('sidebar.runStrict'), '', () => runFlow(id, { strict: true }))}
        <div className="my-1 border-t border-line" />
        {item(<Copy size={13} />, t('sidebar.duplicate'), '', () => duplicateFlow(id))}
        {item(<Pencil size={13} />, t('common.rename'), 'F2', () => renameFlow(id))}
        {item(<Trash2 size={13} />, t('common.delete'), 'Delete', () => deleteFlow(id), true)}
      </div>
    </>
  );
}

function Coverage() {
  const { t } = useI18n();
  const ws = useStore((s) => s.ws);
  const repo = useStore((s) => s.repo)!;
  const jobs = useStore((s) => s.jobs);
  const [covFilter, setCovFilter] = useState<'all' | 'uncovered' | 'covered'>('all');
  const p = ws?.profile;
  const analyzing = jobs.find((j) => j.kind === 'analyze' && j.repo === repo && j.status === 'running');
  const generating = new Set(jobs.filter((j) => j.kind === 'generate' && j.status === 'running' && j.repo === repo).map((j) => j.flow_id));
  const analyze = () => startJob(api.analyze(repo));
  const gen = (j: Journey) => startJob(api.generate({ repo, journey_id: j.id, review: true }));

  if (!p) {
    return (
      <>
        <SectionTitle>{t('sidebar.coverage')}</SectionTitle>
        <Empty icon={<ScanSearch size={22} />} title={analyzing ? t('sidebar.analyzing') : t('sidebar.notAnalyzed')}
          action={analyzing ? <Spinner className="text-ember" /> : <Button variant="ember" icon={<Sparkles size={13} />} onClick={analyze}>{t('sidebar.analyzeWithAi')}</Button>}>
          {t('sidebar.notAnalyzedBody')}
        </Empty>
      </>
    );
  }
  const covered = p.journeys.filter((j) => j.covered_by).length;
  const prio: Record<string, string> = { high: 'var(--color-fail)', medium: 'var(--color-ember)', low: 'var(--color-mute)' };
  const prioLabel: Record<string, string> = { high: t('priority.high'), medium: t('priority.medium'), low: t('priority.low') };
  const order = { high: 0, medium: 1, low: 2 } as Record<string, number>;
  const sorted = [...p.journeys].sort((a, b) => Number(!!a.covered_by) - Number(!!b.covered_by) || (order[a.priority] ?? 3) - (order[b.priority] ?? 3));
  const journeys = sorted.filter((j) => covFilter === 'all' ? true : covFilter === 'covered' ? !!j.covered_by : !j.covered_by);
  const uncovered = sorted.filter((j) => !j.covered_by);

  return (
    <>
      <SectionTitle right={<IconButton icon={analyzing ? <Spinner size={13} /> : <RefreshCw size={13} />} title={t('sidebar.reanalyze')} onClick={analyze} disabled={!!analyzing} />}>{t('sidebar.coverage')}</SectionTitle>
      <div className="min-h-0 flex-1 overflow-auto px-3 pb-3">
        <div className="mb-3">
          <div className="mb-1 flex items-baseline justify-between">
            <span className="text-[12px] text-fg-2">{t('sidebar.journeyCoverage')}</span>
            <span className="font-mono text-[12px]"><b className="text-fg">{covered}</b><span className="text-mute"> / {p.journeys.length}</span></span>
          </div>
          <div className="flex h-1.5 gap-[2px]">
            {sorted.map((j) => <span key={j.id} title={j.title} className="flex-1 rounded-sm" style={{ background: j.covered_by ? 'var(--color-pass)' : 'var(--color-ink-3)' }} />)}
          </div>
          <div className="mt-2 flex gap-1">
            {(['all', 'uncovered', 'covered'] as const).map((k) => (
              <button key={k} type="button" onClick={() => setCovFilter(k)}
                className={`rounded px-1.5 py-0.5 text-[10.5px] ${covFilter === k ? 'bg-ink-3 text-fg' : 'text-mute hover:text-fg-2'}`}>
                {k === 'all' ? t('sidebar.coverageAll') : k === 'uncovered' ? t('sidebar.coverageUncovered') : t('sidebar.coverageCovered')}
              </button>
            ))}
          </div>
          {uncovered.some((j) => j.priority === 'high') && (
            <Button className="mt-2 w-full justify-center" size="sm" variant="subtle" icon={<Sparkles size={12} className="text-ember" />}
              onClick={() => uncovered.filter((j) => j.priority === 'high').slice(0, 4).forEach((j, i) => setTimeout(() => gen(j), i * 300))}>
              {t('sidebar.generateHighPriority')}
            </Button>
          )}
        </div>
        <ul className="space-y-1.5">
          {journeys.map((j) => (
            <li key={j.id} className="rounded-md border border-line bg-ink-0/50 p-2">
              <div className="flex items-start gap-2">
                {j.covered_by ? <CheckCircle2 size={13} className="mt-0.5 shrink-0 text-pass" /> : <CircleDashed size={13} className="mt-0.5 shrink-0 text-mute" />}
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="text-[12.5px] font-semibold">{j.title}</span>
                    <Pill color={prio[j.priority] ?? 'var(--color-mute)'}>{prioLabel[j.priority] ?? j.priority}</Pill>
                  </div>
                  <p className="mt-0.5 text-[11.5px] text-mute">{j.rationale}</p>
                  <details className="mt-1">
                    <summary className="cursor-pointer text-[11px] text-fg-2">{t('sidebar.stepsCount', { n: j.outline.length })}</summary>
                    <ol className="mt-1 list-decimal space-y-0.5 pl-4 text-[11.5px] text-fg-2">{j.outline.map((o, i) => <li key={i}>{o}</li>)}</ol>
                  </details>
                </div>
              </div>
              <div className="mt-1.5 flex justify-end">
                {j.covered_by ? (
                  <Button size="sm" variant="ghost" onClick={() => openTab('flow', j.covered_by!, j.title)}>{t('sidebar.openFlow')}</Button>
                ) : generating.has(j.id) ? (
                  <span className="flex items-center gap-1 text-[11.5px] text-ember"><Spinner size={11} />{t('sidebar.generating')}</span>
                ) : (
                  <Button size="sm" variant="subtle" icon={<Sparkles size={11} className="text-ember" />} onClick={() => gen(j)}>{t('sidebar.generateTest')}</Button>
                )}
              </div>
            </li>
          ))}
        </ul>
        {p.screens.length > 0 && (
          <details className="mt-3">
            <summary className="cursor-pointer text-[12px] font-semibold text-fg-2">{t('sidebar.screensCount', { n: p.screens.length })}</summary>
            <ul className="mt-1 space-y-1">
              {p.screens.map((s) => (
                <li key={s.path + s.name} className="text-[11.5px]">
                  <span className="font-mono text-steel">{s.path}</span> <span className="text-fg-2">{s.name}</span>
                  <div className="text-mute">{s.purpose}</div>
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </>
  );
}

function RunsList() {
  const { t } = useI18n();
  const runs = useStore((s) => s.runs);
  const [filter, setFilter] = useState<'all' | 'failed' | 'passed'>('all');
  const shown = runs.filter((r) => filter === 'all' ? true : filter === 'passed' ? r.status === 'passed' : r.status !== 'passed');
  return (
    <>
      <SectionTitle>{t('sidebar.runs')}</SectionTitle>
      {runs.length > 0 && (
        <div className="flex shrink-0 gap-1 border-b border-line px-2.5 pb-2">
          {(['all', 'failed', 'passed'] as const).map((k) => (
            <button key={k} type="button" onClick={() => setFilter(k)}
              className={`rounded px-1.5 py-0.5 text-[10.5px] ${filter === k ? 'bg-ink-3 text-fg' : 'text-mute hover:text-fg-2'}`}>
              {k === 'all' ? t('sidebar.runsAll') : k === 'failed' ? t('sidebar.runsFailed') : t('sidebar.runsPassed')}
            </button>
          ))}
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-auto pb-2">
        {shown.length === 0 && <Empty title={t('sidebar.noRuns')}>{t('sidebar.noRunsBody')}</Empty>}
        {shown.map((r) => (
          <button key={r.id} type="button" onClick={() => openTab('run', r.id, t('tab.run', { id: r.flow_id }))} className="flex w-full items-start gap-2 px-3 py-1.5 text-left hover:bg-ink-2">
            <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full" style={{ background: STATUS_COLOR[r.status] }} />
            <div className="min-w-0 flex-1">
              <div className="truncate text-[12.5px]">{r.flow_title}</div>
              <div className="flex flex-wrap gap-x-2 text-[11px] text-mute">
                <span>{fmtAgo(r.started_at)}</span>
                <span>{fmtMs(r.duration_ms)}</span>
                <span>{r.passed}/{r.total}</span>
                {r.cache.replayed > 0 && <span className="text-tide">{t('sidebar.replayedCount', { n: r.cache.replayed })}</span>}
                {r.strict_cache && <span className="text-steel">strict</span>}
                {r.has_triage && <span className="text-ember">{t('sidebar.triaged')}</span>}
              </div>
            </div>
          </button>
        ))}
      </div>
    </>
  );
}

function JobsList() {
  const { t } = useI18n();
  const repo = useStore((s) => s.repo);
  const jobs = useStore((s) => s.jobs).filter((j) => !j.repo || j.repo === repo);
  return (
    <>
      <SectionTitle>{t('sidebar.jobs')}</SectionTitle>
      <div className="min-h-0 flex-1 overflow-auto pb-2">
        {jobs.length === 0 && <Empty title={t('sidebar.noJobs')} />}
        {jobs.map((j) => (
          <button key={j.id} type="button" onClick={() => setState({ aiJob: j.id, aiPanel: true })} className="flex w-full items-start gap-2 px-3 py-1.5 text-left hover:bg-ink-2">
            <span className="mt-0.5"><JobIcon job={j} /></span>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[12.5px]">{j.title}</div>
              <div className="text-[11px] text-mute">{fmtAgo(j.started_at)}{j.cost_usd ? `  $${j.cost_usd.toFixed(3)}` : ''}</div>
            </div>
          </button>
        ))}
      </div>
    </>
  );
}
