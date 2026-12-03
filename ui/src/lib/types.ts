// サーバー（Rust）の型に対応する TypeScript 型。

export type Lang = 'ja' | 'en';
export type LangPref = 'auto' | Lang;

export interface Locator {
  role?: string; name?: string; label?: string; placeholder?: string; text?: string; testId?: string;
  alt?: string; title?: string; css?: string; target?: string; exact?: boolean; nth?: number; within?: Locator;
}

export interface Step {
  kind: string;
  note?: string;
  line?: number;
  [k: string]: unknown;
}

export interface Flow {
  id: string; title: string; description: string; tags: string[]; priority?: string | null;
  start?: string | null; vars: Record<string, string>; steps: Step[];
}

export type Severity = 'error' | 'warning' | 'info';
export interface Diagnostic { code: string; severity: Severity; message: string; step: number | null; line: number | null; fix?: string }
export interface FlowHealth {
  total_steps: number; deterministic_steps: number; act_steps: number; act_cached: number; assert_steps: number;
  verification_steps: number; determinism: number; diagnostics: Diagnostic[];
}
export interface ParseIssue { message: string; line: number | null }
export interface StepCacheInfo {
  key: string;
  entry: CacheEntry;
}
export interface FlowEntry {
  id: string; rel_path: string; text: string; flow: Flow | null; parse_error: ParseIssue | null;
  health: FlowHealth | null; cached_entries: number; cached_steps: number[];
  cached_step_details?: Record<string, StepCacheInfo>;
}

export interface StartCommand { command: string; port?: number | null; ready_path: string; env: Record<string, string>; cwd?: string | null }
export interface ProjectConfig {
  base_url?: string | null; start?: StartCommand | null; headless: boolean; act_model?: string | null; author_model?: string | null;
  step_timeout_ms: number; max_act_rounds: number; locale?: string | null;
}
export interface Journey { id: string; title: string; priority: string; rationale: string; outline: string[]; covered_by?: string | null }
export interface ScreenInfo { path: string; name: string; purpose: string; source?: string | null }
export interface AppProfile {
  summary: string; framework: string; start?: StartCommand | null; auth: { required: boolean; method: string; notes: string };
  screens: ScreenInfo[]; journeys: Journey[]; test_data_notes: string; risks: string[]; generated_at: string; model?: string | null;
}
export interface Workspace {
  repo_root: string; repo_name: string; initialized: boolean; config: ProjectConfig; profile: AppProfile | null; flows: FlowEntry[];
}

export interface RepoEntry { path: string; name: string; remote?: string | null; added_at: string; last_opened?: string | null }
export interface StateInfo { repos: RepoEntry[]; active: string | null; version: string; home: string; desktop: boolean; lang: Lang; lang_pref: Lang | null }

export interface RouteHint { path: string; source: string; kind: string }
export interface RepoScan {
  name: string; git: { remote?: string | null; branch?: string | null; head?: string | null; dirty: boolean };
  package_manager?: string | null; frameworks: string[]; scripts: Record<string, string>; dev_commands: string[];
  routes: RouteHint[]; existing_tests: string[]; test_tools: string[]; languages: Record<string, number>; file_count: number;
}

export type JobStatus = 'running' | 'succeeded' | 'failed' | 'cancelled';
export interface JobLog { at: string; level: string; message: string }
export interface Job {
  id: string; kind: string; repo?: string | null; title: string; status: JobStatus; started_at: string; finished_at?: string | null;
  logs: JobLog[]; result?: any; error?: string | null; cost_usd?: number | null; flow_id?: string | null;
}

export type RunStatus = 'queued' | 'running' | 'passed' | 'failed' | 'error' | 'cancelled';
export type StepStatus = 'pending' | 'running' | 'passed' | 'failed' | 'skipped';
export type StepSource = 'deterministic' | 'replayed' | 'ai' | 'handed_off' | 'ai_judge';
export interface StepResult {
  index: number; keyword: string; label: string; status: StepStatus; source: StepSource; duration_ms: number;
  url?: string | null; screenshot?: string | null; error?: string | null; resolved: Step[]; ai_reason?: string | null;
  harden_suggestion: Step[]; line?: number | null;
}
export interface CacheStats { replayed: number; handed_off: number; missed: number; saved: number; not_saved: number }
export interface Triage { verdict: string; confidence: string; summary: string; evidence: string[]; fixed_flow?: string | null; bug_report?: string | null }
export interface RunReport {
  id: string; flow_id: string; flow_title: string; repo_root: string; status: RunStatus; started_at: string; finished_at?: string | null;
  duration_ms: number; base_url: string; strict_cache: boolean; steps: StepResult[]; cache: CacheStats;
  ai_calls: { purpose: string; duration_ms: number; cost_usd?: number | null; model?: string | null }[];
  console_errors: { level: string; text: string }[]; error?: string | null; triage?: Triage | null; flow_text: string;
  artifact_base?: string;
}
export interface RunSummary {
  id: string; flow_id: string; flow_title: string; status: RunStatus; started_at: string; duration_ms: number; cache: CacheStats;
  passed: number; failed: number; total: number; cost_usd: number; ai_calls: number; strict_cache: boolean; has_triage: boolean;
}

export type FileOperation = 'create' | 'update' | 'delete';
export interface FileChange { rel_path: string; operation: FileOperation; before?: string | null; after?: string | null; diff: string; additions: number; deletions: number }
export interface TransactionPlan { id: string; title: string; summary: string; changes: FileChange[] }
export interface Snapshot { id: string; title: string; created_at: string; files: { rel_path: string }[] }

export interface CacheEntry { instruction: string; steps: Step[]; recorded_at: string; model?: string | null; url_path?: string | null; hits: number }
export interface FlowCache { version: number; flow_id: string; entries: Record<string, CacheEntry> }

export interface RuntimeInfo {
  runtime: { node?: string | null; npm: boolean; playwright_installed: boolean; playwright_version?: string | null; chromium_installed: boolean; chrome_available: boolean; runtime_dir: string; ready: boolean; hint?: string | null };
  claude: { available: boolean; version?: string | null };
}
export interface AppStatus { running: boolean; base_url?: string | null; command?: string | null; pid?: number | null; external: boolean; logs: string[] }

export interface ReviewFinding { severity: string; step?: number | null; title: string; detail: string }
export interface ReviewResult { summary: string; score: number; findings: ReviewFinding[]; revised_yaml?: string | null; cost_usd?: number | null }

export type RunEvent =
  | { type: 'run_started'; run_id: string; flow_id: string; total_steps: number }
  | { type: 'step_started'; run_id: string; index: number; label: string }
  | { type: 'step_finished'; run_id: string; result: StepResult }
  | { type: 'log'; run_id: string; level: string; message: string }
  | { type: 'run_finished'; run_id: string; status: RunStatus };

export type WsEvent =
  | { type: 'job'; payload: Job }
  | { type: 'job_log'; payload: { job_id: string; log: JobLog } }
  | { type: 'run'; payload: RunEvent }
  | { type: 'workspace_changed'; payload: { repo: string } }
  | { type: 'repos_changed' }
  | { type: 'preferences_changed'; payload: { lang: Lang; lang_pref: Lang | null } };
