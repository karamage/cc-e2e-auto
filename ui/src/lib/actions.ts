// 画面から呼ぶ操作。API 呼び出し・ストア更新・トースト表示をまとめる。
import { api } from './api';
import { applyDocumentLang, LANGUAGES, readStoredLangPref, resolveLang, t, writeStoredLangPref } from './i18n';
import { closeTab, confirmDialog, getState, openTab, promptDialog, setState, toast, upsertJob, type LiveRun } from './store';
import type { Job, LangPref, RunEvent, WsEvent } from './types';

/** このセッションで自分が始めたジョブ（完了時に差分を開く対象） */
const myJobs = new Set<string>();

export async function boot() {
  const info = await api.state();
  const storedPref = readStoredLangPref();
  // サーバーに保存された設定があればそれを優先。auto のときはブラウザ設定があれば同期、無ければサーバー判定に従う。
  let langPref: LangPref = info.lang_pref ?? storedPref;
  let lang = info.lang_pref ? info.lang : storedPref !== 'auto' ? resolveLang(storedPref) : info.lang;
  if (!info.lang_pref && storedPref !== 'auto' && lang !== info.lang) {
    const saved = await api.savePreferences(storedPref).catch(() => null);
    if (saved) lang = saved.lang;
  } else if (info.lang_pref) {
    writeStoredLangPref(info.lang_pref);
    langPref = info.lang_pref;
  }
  applyDocumentLang(lang);
  setState({ info, lang, langPref });
  const jobs = await api.jobs().catch(() => []);
  setState({ jobs });
  if (info.active) await selectRepo(info.active, false);
  connectWs();
}

export async function setLanguage(pref: LangPref, notify = false) {
  writeStoredLangPref(pref);
  const optimistic = resolveLang(pref);
  applyDocumentLang(optimistic);
  setState({ langPref: pref, lang: optimistic });
  try {
    const res = await api.savePreferences(pref);
    const resolvedPref: LangPref = res.lang_pref ?? 'auto';
    applyDocumentLang(res.lang);
    setState({ langPref: resolvedPref, lang: res.lang });
    await refreshWorkspace();
    if (notify) {
      const label = LANGUAGES.find((l) => l.code === res.lang)?.label ?? res.lang;
      toast(t('lang.switched', { lang: label }), 'info');
    }
  } catch (e) {
    toast(String((e as Error).message), 'error');
  }
}

export async function refreshInfo() {
  setState({ info: await api.state() });
}

export async function selectRepo(path: string, activate = true) {
  try {
    if (activate) await api.activate(path);
    const ws = await api.workspace(path);
    setState({ repo: path, ws, tabs: [], activeTab: null, drafts: {}, live: {}, latestRunByFlow: {} });
    openTab('overview', path, ws.repo_name);
    await refreshInfo();
  } catch (e) {
    toast(String((e as Error).message), 'error');
  }
}

export async function refreshWorkspace() {
  const { repo } = getState();
  if (!repo) return;
  try {
    setState({ ws: await api.workspace(repo) });
  } catch {
    /* 一時的な失敗は次の通知で回復する */
  }
}

export async function registerRepo(body: { path?: string; pick_dialog?: boolean; analyze?: boolean }) {
  try {
    const r = await api.register(body);
    if (r.analyze_job) {
      myJobs.add(r.analyze_job);
      setState({ aiJob: r.analyze_job, aiPanel: true });
    }
    await selectRepo(r.path, false);
    toast(r.analyze_job ? t('action.repoRegisteredAnalyzing') : t('action.repoOpened'), 'success');
  } catch (e) {
    const msg = String((e as Error).message);
    if (msg !== 'キャンセルされました' && msg !== 'Cancelled') toast(msg, 'error');
  }
}

export function trackJob(jobId: string, focus = true) {
  myJobs.add(jobId);
  if (focus) setState({ aiJob: jobId, aiPanel: true });
}

export async function startJob(p: Promise<{ job_id: string }>, focus = true) {
  try {
    const { job_id } = await p;
    trackJob(job_id, focus);
    return job_id;
  } catch (e) {
    toast(String((e as Error).message), 'error');
    return null;
  }
}

export function currentText(flowId: string): string {
  const s = getState();
  return s.drafts[flowId] ?? s.ws?.flows.find((f) => f.id === flowId)?.text ?? '';
}

export async function saveFlow(flowId: string, text?: string) {
  const s = getState();
  if (!s.repo) return;
  const body = text ?? currentText(flowId);
  try {
    await api.saveFlow(s.repo, flowId, body);
    setState((st) => {
      const drafts = { ...st.drafts };
      delete drafts[flowId];
      return { drafts };
    });
    await refreshWorkspace();
  } catch (e) {
    toast(String((e as Error).message), 'error');
  }
}

export async function runFlow(flowId: string, opts: { strict?: boolean; stopAfter?: number; headed?: boolean; noAi?: boolean } = {}) {
  const s = getState();
  if (!s.repo) return;
  const dirty = s.drafts[flowId] !== undefined;
  try {
    // 未保存の変更は保存してから実行する（実行結果とファイルを一致させる）
    if (dirty) await saveFlow(flowId);
    const r = await api.run({ repo: s.repo, id: flowId, strict: opts.strict, stop_after: opts.stopAfter, headed: opts.headed, no_ai: opts.noAi });
    myJobs.add(r.job_id);
    setState((st) => ({
      latestRunByFlow: { ...st.latestRunByFlow, [flowId]: r.run_id },
      live: { ...st.live, [r.run_id]: { runId: r.run_id, flowId, jobId: r.job_id, artifactBase: r.artifact_base, status: 'queued', current: null, steps: {}, total: 0, logs: [] } },
      bottom: true,
      bottomTab: 'activity',
    }));
  } catch (e) {
    toast(String((e as Error).message), 'error');
  }
}

export async function applyDiff() {
  const s = getState();
  const d = s.diff;
  if (!d || !s.repo) return;
  try {
    if (d.plan) {
      await api.planApply(s.repo, d.plan);
      await refreshWorkspace();
      if (d.openAfter) {
        const f = getState().ws?.flows.find((x) => x.id === d.openAfter);
        openTab('flow', d.openAfter, f?.flow?.title ?? d.openAfter);
      }
    } else {
      // 変更前の内容をスナップショットに残すため、サーバーの計画として適用する
      const plan = await api.planPreview(s.repo, d.title, [{ rel_path: `.cc-e2e/flows/${d.flowId}.yaml`, content: d.after }], d.summary ?? '');
      if (plan.changes.length) await api.planApply(s.repo, plan);
      setState((st) => {
        const drafts = { ...st.drafts };
        delete drafts[d.flowId];
        return { drafts };
      });
      await refreshWorkspace();
    }
    setState({ diff: null });
    toast(t('action.changesApplied'), 'success');
  } catch (e) {
    toast(String((e as Error).message), 'error');
  }
}

function onJobFinished(job: Job) {
  const mine = myJobs.has(job.id);
  if (job.status === 'failed' && mine) {
    toast(t('action.jobFailed', { title: job.title, error: job.error ?? t('action.failedFallback') }), 'error');
  }
  if (job.status !== 'succeeded') return;
  const r = job.result ?? {};
  switch (job.kind) {
    case 'analyze':
      refreshWorkspace();
      if (mine) toast(t('action.analyzeDone'), 'success');
      if (mine) setState({ activity: 'coverage', sidebar: true });
      break;
    case 'generate':
      if (mine && r.plan) {
        setState({
          diff: {
            title: t('action.newFlowTitle', { id: r.flow.id }),
            summary: r.flow.summary,
            flowId: r.flow.id,
            before: '',
            after: r.flow.yaml,
            notes: [
              ...(r.flow.assumptions ?? []).map((a: string) => t('action.assumptionPrefix', { text: a })),
              ...(r.review?.findings ?? []).map((f: any) => t('action.reviewFindingPrefix', { severity: f.severity, title: f.title })),
            ],
            plan: r.plan,
            openAfter: r.flow.id,
          },
        });
      }
      break;
    case 'edit':
      if (mine) {
        setState({
          diff: {
            title: t('action.aiEditTitle', { id: r.flow.id }),
            summary: r.flow.summary,
            flowId: r.flow.id,
            before: r.base_text ?? currentText(r.flow.id),
            after: r.flow.yaml,
          },
        });
      }
      break;
    case 'review':
      // レビュー結果は AI パネルに出す。修正版がある場合は差分ボタンから開く
      break;
    case 'run':
    case 'batch':
      refreshWorkspace();
      break;
    case 'setup':
      if (mine) toast(t('action.runtimeInstalled'), 'success');
      break;
  }
}

function onRunEvent(ev: RunEvent) {
  setState((s) => {
    const prev: LiveRun = s.live[ev.run_id] ?? { runId: ev.run_id, flowId: (ev as any).flow_id ?? '', status: 'running', current: null, steps: {}, total: 0, logs: [] };
    let next: LiveRun = prev;
    const patch: any = {};
    switch (ev.type) {
      case 'run_started':
        next = { ...prev, flowId: ev.flow_id, status: 'running', total: ev.total_steps };
        patch.latestRunByFlow = { ...s.latestRunByFlow, [ev.flow_id]: ev.run_id };
        break;
      case 'step_started':
        next = { ...prev, current: ev.index };
        break;
      case 'step_finished':
        next = { ...prev, steps: { ...prev.steps, [ev.result.index]: ev.result } };
        break;
      case 'log':
        next = { ...prev, logs: [...prev.logs.slice(-300), { level: ev.level, message: ev.message }] };
        break;
      case 'run_finished':
        next = { ...prev, status: ev.status, current: null };
        break;
    }
    return { ...patch, live: { ...s.live, [ev.run_id]: next } };
  });
  if (ev.type === 'run_finished') {
    const live = getState().live[ev.run_id];
    const label = ev.status === 'passed' ? t('status.passed') : ev.status === 'failed' ? t('status.failed') : ev.status;
    toast(t('action.runFinished', { flowId: live?.flowId ?? '', status: label }), ev.status === 'passed' ? 'success' : ev.status === 'failed' ? 'error' : 'info');
  }
}

let ws: WebSocket | null = null;
export function connectWs() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  ws = new WebSocket(`${proto}://${location.host}/ws`);
  ws.onmessage = (m) => {
    const ev = JSON.parse(m.data) as WsEvent;
    switch (ev.type) {
      case 'job': {
        const prev = getState().jobs.find((j) => j.id === ev.payload.id);
        upsertJob(ev.payload);
        if (ev.payload.status !== 'running' && prev?.status !== ev.payload.status) onJobFinished(ev.payload);
        break;
      }
      case 'job_log':
        setState((s) => ({ jobs: s.jobs.map((j) => (j.id === ev.payload.job_id ? { ...j, logs: [...j.logs.slice(-500), ev.payload.log] } : j)) }));
        break;
      case 'run':
        onRunEvent(ev.payload);
        break;
      case 'workspace_changed':
        if (ev.payload.repo === getState().repo) refreshWorkspace();
        break;
      case 'repos_changed':
        refreshInfo();
        break;
      case 'preferences_changed': {
        const pref: LangPref = ev.payload.lang_pref ?? 'auto';
        writeStoredLangPref(pref);
        applyDocumentLang(ev.payload.lang);
        setState({ lang: ev.payload.lang, langPref: pref });
        break;
      }
    }
  };
  ws.onclose = () => setTimeout(connectWs, 1500);
}

/** フローを削除する。確認のうえ、スナップショット経由で消すので「元に戻す」で復元できる。 */
export async function deleteFlow(flowId: string, ask = true) {
  const s = getState();
  if (!s.repo) return;
  const title = s.ws?.flows.find((f) => f.id === flowId)?.flow?.title ?? flowId;
  if (ask && !(await confirmDialog({
    title: t('action.deleteFlowTitle', { title }),
    body: t('action.deleteFlowBody', { id: flowId }),
    confirmLabel: t('common.delete'),
    danger: true,
  }))) return;
  try {
    const repo = s.repo;
    const snap = await api.deleteFlow(repo, flowId);
    closeTab(`flow:${flowId}`);
    setState((st) => {
      const drafts = { ...st.drafts };
      delete drafts[flowId];
      return { drafts };
    });
    await refreshWorkspace();
    toast(t('action.deletedFlow', { title }), 'info', {
      label: t('common.undo'),
      run: async () => {
        await api.rollback(repo, snap.id);
        await refreshWorkspace();
        toast(t('action.restoredFlow', { title }), 'success');
      },
    });
  } catch (e) {
    toast(String((e as Error).message), 'error');
  }
}

/** フロー ID（ファイル名）を変える。 */
export async function renameFlow(flowId: string) {
  const s = getState();
  if (!s.repo) return;
  const ids = new Set(s.ws?.flows.map((f) => f.id));
  const next = await promptDialog({
    title: t('action.renameTitle'),
    body: t('action.renameBody'),
    confirmLabel: t('action.renameConfirm'),
    input: flowId,
    inputHint: t('action.renameHint'),
    validate: (v) => (!/^[a-z0-9][a-z0-9-]*$/.test(v) ? t('action.renameInvalid') : v !== flowId && ids.has(v) ? t('action.renameExists', { id: v }) : null),
  });
  if (!next || next === flowId) return;
  try {
    if (s.drafts[flowId] !== undefined) await saveFlow(flowId);
    await api.renameFlow(s.repo, flowId, next);
    const wasOpen = getState().tabs.some((t) => t.key === `flow:${flowId}`);
    closeTab(`flow:${flowId}`);
    await refreshWorkspace();
    if (wasOpen) openTab('flow', next, getState().ws?.flows.find((f) => f.id === next)?.flow?.title ?? next);
    toast(t('action.renamedFlow', { from: flowId, to: next }), 'success');
  } catch (e) {
    toast(String((e as Error).message), 'error');
  }
}
