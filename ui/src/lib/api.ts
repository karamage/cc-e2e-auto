// REST API クライアント。エラーはサーバーの { error } をそのまま投げる。
import type {
  AppProfile, AppStatus, FlowCache, FlowEntry, Job, ProjectConfig, RepoScan, RunReport, RunSummary, RuntimeInfo,
  Snapshot, StateInfo, Step, TransactionPlan, Workspace,
} from './types';

async function req<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) throw new Error(data?.error ?? `${res.status} ${res.statusText}`);
  return data as T;
}
const get = <T,>(url: string) => req<T>('GET', url);
const post = <T,>(url: string, body: unknown) => req<T>('POST', url, body);
const q = (repo: string) => `repo=${encodeURIComponent(repo)}`;

export const api = {
  secrets: (repo: string) => get<{ name: string; stored: boolean; in_env: boolean; used_by: string[] }[]>(`/api/secrets?repo=${encodeURIComponent(repo)}`),
  saveSecrets: (repo: string, values: Record<string, string | null>) => post<{ ok: boolean }>('/api/secrets/save', { repo, values }),
  state: () => get<StateInfo>('/api/state'),
  savePreferences: (lang: 'auto' | 'ja' | 'en') => post<{ lang: 'ja' | 'en'; lang_pref: 'ja' | 'en' | null }>('/api/preferences', { lang }),
  register: (body: { path?: string; pick_dialog?: boolean; analyze?: boolean }) => post<{ path: string; analyze_job: string | null }>('/api/repos/register', body),
  removeRepo: (path: string) => post('/api/repos/remove', { path }),
  activate: (path: string) => post('/api/repos/activate', { path }),
  workspace: (repo: string) => get<Workspace>(`/api/workspace?${q(repo)}`),
  scan: (repo: string) => get<RepoScan>(`/api/scan?${q(repo)}`),
  lint: (repo: string, id: string, text: string) => post<FlowEntry>('/api/flows/lint', { repo, id, text }),
  saveFlow: (repo: string, id: string, text: string) => post<FlowEntry>('/api/flows/save', { repo, id, text }),
  deleteFlow: (repo: string, id: string) => post<Snapshot>('/api/flows/delete', { repo, id }),
  renameFlow: (repo: string, id: string, new_id: string) => post<{ id: string }>('/api/flows/rename', { repo, id, new_id }),
  harden: (repo: string, id: string, text: string, step_index: number, steps: Step[]) => post<{ yaml: string }>('/api/flows/harden', { repo, id, text, step_index, steps }),
  inlineAct: (repo: string, id: string, text: string, step_index: number) => post<{ yaml: string }>('/api/flows/inline_act', { repo, id, text, step_index }),
  exportFlow: (repo: string, id: string, write: boolean) => post<{ code: string; warnings: string[]; coverage: number; rel_path: string; written: boolean }>('/api/flows/export', { repo, id, write }),
  cache: (repo: string, id: string) => get<FlowCache>(`/api/cache?${q(repo)}&id=${encodeURIComponent(id)}`),
  clearCache: (repo: string, id: string, key?: string) => post<FlowCache>('/api/cache/clear', { repo, id, key }),
  planPreview: (repo: string, title: string, writes: { rel_path: string; content: string | null }[], summary = '') => post<TransactionPlan>('/api/plan/preview', { repo, title, summary, writes }),
  planApply: (repo: string, plan: TransactionPlan) => post<Snapshot>('/api/plan/apply', { repo, plan }),
  snapshots: (repo: string) => get<Snapshot[]>(`/api/snapshots?${q(repo)}`),
  rollback: (repo: string, id: string) => post('/api/snapshots/rollback', { repo, id }),
  saveConfig: (repo: string, config: ProjectConfig) => post<ProjectConfig>('/api/config/save', { repo, config }),
  saveProfile: (repo: string, profile: AppProfile) => post<AppProfile>('/api/profile/save', { repo, profile }),
  analyze: (repo: string, model?: string) => post<{ job_id: string }>('/api/ai/analyze', { repo, model }),
  generate: (body: { repo: string; journey_id?: string; request?: string; model?: string; review?: boolean }) => post<{ job_id: string }>('/api/ai/generate', body),
  edit: (body: { repo: string; id: string; text: string; instruction: string; selection?: string }) => post<{ job_id: string }>('/api/ai/edit', body),
  review: (body: { repo: string; id: string; text: string }) => post<{ job_id: string }>('/api/ai/review', body),
  triage: (repo: string, run_id: string) => post<{ job_id: string }>('/api/ai/triage', { repo, run_id }),
  run: (body: { repo: string; id: string; text?: string; strict?: boolean; no_ai?: boolean; headed?: boolean; stop_after?: number; auto_triage?: boolean }) => post<{ job_id: string; run_id: string; artifact_base: string }>('/api/runs/start', body),
  runBatch: (repo: string, ids: string[], strict = false) => post<{ job_id: string }>('/api/runs/batch', { repo, ids, strict }),
  runs: (repo: string, flow?: string) => get<RunSummary[]>(`/api/runs?${q(repo)}${flow ? `&flow=${encodeURIComponent(flow)}` : ''}`),
  report: (repo: string, id: string) => get<RunReport>(`/api/runs/${encodeURIComponent(id)}?${q(repo)}`),
  jobs: () => get<Job[]>('/api/jobs'),
  job: (id: string) => get<Job>(`/api/jobs/${id}`),
  cancelJob: (id: string) => post(`/api/jobs/${id}/cancel`, {}),
  runtime: () => get<RuntimeInfo>('/api/runtime'),
  installRuntime: (chromium: boolean) => post<{ job_id: string }>('/api/runtime/install', { chromium }),
  appStatus: (repo: string) => get<AppStatus>(`/api/app/status?${q(repo)}`),
  appStart: (repo: string) => post<{ base_url: string }>('/api/app/start', { repo }),
  appStop: (repo: string) => post('/api/app/stop', { repo }),
};
