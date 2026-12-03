// 画面から呼ぶ操作。API 呼び出し・ストア更新・トースト表示をまとめる。
import { api } from './api';
import { closeTab, confirmDialog, getState, openTab, promptDialog, setState, toast, upsertJob, type LiveRun } from './store';
import type { Job, RunEvent, WsEvent } from './types';

/** このセッションで自分が始めたジョブ（完了時に差分を開く対象） */
const myJobs = new Set<string>();

export async function boot() {
  const info = await api.state();
  setState({ info });
  const jobs = await api.jobs().catch(() => []);
  setState({ jobs });
  if (info.active) await selectRepo(info.active, false);
  connectWs();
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
    toast(r.analyze_job ? 'リポジトリを登録しました。AI が解析を始めています' : 'リポジトリを開きました', 'success');
  } catch (e) {
    const msg = String((e as Error).message);
    if (msg !== 'キャンセルされました') toast(msg, 'error');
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
    toast('変更を適用しました', 'success');
  } catch (e) {
    toast(String((e as Error).message), 'error');
  }
}

function onJobFinished(job: Job) {
  const mine = myJobs.has(job.id);
  if (job.status === 'failed' && mine) toast(`${job.title}: ${job.error ?? '失敗しました'}`, 'error');
  if (job.status !== 'succeeded') return;
  const r = job.result ?? {};
  switch (job.kind) {
    case 'analyze':
      refreshWorkspace();
      if (mine) toast('解析が終わりました。カバレッジからテストを作れます', 'success');
      if (mine) setState({ activity: 'coverage', sidebar: true });
      break;
    case 'generate':
      if (mine && r.plan) {
        setState({
          diff: {
            title: `新しいフロー: ${r.flow.id}`,
            summary: r.flow.summary,
            flowId: r.flow.id,
            before: '',
            after: r.flow.yaml,
            notes: [...(r.flow.assumptions ?? []).map((a: string) => `前提: ${a}`), ...(r.review?.findings ?? []).map((f: any) => `レビュー[${f.severity}] ${f.title}`)],
            plan: r.plan,
            openAfter: r.flow.id,
          },
        });
      }
      break;
    case 'edit':
      if (mine) setState({ diff: { title: `AI 編集: ${r.flow.id}`, summary: r.flow.summary, flowId: r.flow.id, before: r.base_text ?? currentText(r.flow.id), after: r.flow.yaml } });
      break;
    case 'review':
      // レビュー結果は AI パネルに出す。修正版がある場合は差分ボタンから開く
      break;
    case 'run':
    case 'batch':
      refreshWorkspace();
      break;
    case 'setup':
      if (mine) toast('ランタイムを導入しました', 'success');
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
    const label = ev.status === 'passed' ? '成功' : ev.status === 'failed' ? '失敗' : ev.status;
    toast(`${live?.flowId ?? ''} の実行: ${label}`, ev.status === 'passed' ? 'success' : ev.status === 'failed' ? 'error' : 'info');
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
    title: `「${title}」を削除しますか？`,
    body: `.cc-e2e/flows/${flowId}.yaml と記録（キャッシュ）を消します。直後の「元に戻す」か、設定 › スナップショットから戻せます。`,
    confirmLabel: '削除',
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
    toast(`「${title}」を削除しました`, 'info', {
      label: '元に戻す',
      run: async () => {
        await api.rollback(repo, snap.id);
        await refreshWorkspace();
        toast(`「${title}」を戻しました`, 'success');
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
    title: 'フロー ID を変更',
    body: 'ファイル名（.cc-e2e/flows/<ID>.yaml）が変わります。記録（キャッシュ）も引き継ぎます。',
    confirmLabel: '変更',
    input: flowId,
    inputHint: '英小文字・数字・ハイフン',
    validate: (v) => (!/^[a-z0-9][a-z0-9-]*$/.test(v) ? '英小文字・数字・ハイフンで、先頭は英数字にしてください' : v !== flowId && ids.has(v) ? `${v} は既にあります` : null),
  });
  if (!next || next === flowId) return;
  try {
    if (s.drafts[flowId] !== undefined) await saveFlow(flowId);
    await api.renameFlow(s.repo, flowId, next);
    const wasOpen = getState().tabs.some((t) => t.key === `flow:${flowId}`);
    closeTab(`flow:${flowId}`);
    await refreshWorkspace();
    if (wasOpen) openTab('flow', next, getState().ws?.flows.find((f) => f.id === next)?.flow?.title ?? next);
    toast(`${flowId} → ${next} に変更しました`, 'success');
  } catch (e) {
    toast(String((e as Error).message), 'error');
  }
}
