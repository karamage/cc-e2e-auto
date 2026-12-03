//! スタジオの共有状態: 登録リポジトリ・ジョブ・実行中アプリ・WebSocket 配信・ファイル監視。

use anyhow::{Result, bail};
use e2e_core::i18n::{Lang, apply_lang_pref, current_lang, is_ja};
use e2e_core::report::RunEvent;
use e2e_core::scan::GitInfo;
use e2e_runtime::app_server::AppServer;
use e2e_runtime::home::home_dir;
use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::AtomicBool;
use tokio::sync::{Mutex, RwLock, broadcast};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RepoEntry {
    pub path: String,
    pub name: String,
    #[serde(default)]
    pub remote: Option<String>,
    pub added_at: String,
    #[serde(default)]
    pub last_opened: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum JobStatus {
    Running,
    Succeeded,
    Failed,
    Cancelled,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JobLog {
    pub at: String,
    /// info / warn / error / ai / tool
    pub level: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Job {
    pub id: String,
    /// analyze / generate / edit / review / triage / run / batch / setup
    pub kind: String,
    pub repo: Option<String>,
    pub title: String,
    pub status: JobStatus,
    pub started_at: String,
    pub finished_at: Option<String>,
    pub logs: Vec<JobLog>,
    pub result: Option<Value>,
    pub error: Option<String>,
    pub cost_usd: Option<f64>,
    /// 対象フロー（あれば）
    pub flow_id: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Preferences {
    #[serde(default)]
    pub lang: Option<Lang>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", content = "payload", rename_all = "snake_case")]
pub enum WsEvent {
    Job(Job),
    JobLog { job_id: String, log: JobLog },
    Run(RunEvent),
    WorkspaceChanged { repo: String },
    ReposChanged,
    PreferencesChanged { lang: Lang, lang_pref: Option<Lang> },
}

pub struct StudioState {
    pub repos: RwLock<Vec<RepoEntry>>,
    pub active: RwLock<Option<PathBuf>>,
    pub jobs: RwLock<Vec<Job>>,
    pub cancels: Mutex<HashMap<String, Arc<AtomicBool>>>,
    pub app_servers: Mutex<HashMap<PathBuf, AppServer>>,
    pub lang_pref: RwLock<Option<Lang>>,
    pub ws_tx: broadcast::Sender<WsEvent>,
    watcher: Mutex<Option<RecommendedWatcher>>,
}

const MAX_JOBS: usize = 200;
const MAX_JOB_LOGS: usize = 600;

fn repos_path() -> PathBuf {
    home_dir().join("repos.json")
}

fn preferences_path() -> PathBuf {
    home_dir().join("preferences.json")
}

pub fn load_preferences() -> Preferences {
    std::fs::read_to_string(preferences_path())
        .ok()
        .and_then(|t| serde_json::from_str::<Preferences>(&t).ok())
        .unwrap_or_default()
}

pub fn save_preferences(prefs: &Preferences) {
    let p = preferences_path();
    if let Some(parent) = p.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(json) = serde_json::to_string_pretty(prefs) {
        let _ = std::fs::write(p, json);
    }
}

pub fn load_repos() -> Vec<RepoEntry> {
    std::fs::read_to_string(repos_path())
        .ok()
        .and_then(|t| serde_json::from_str::<Vec<RepoEntry>>(&t).ok())
        .unwrap_or_default()
        .into_iter()
        .filter(|r| Path::new(&r.path).is_dir())
        .collect()
}

fn save_repos(list: &[RepoEntry]) {
    let p = repos_path();
    if let Some(parent) = p.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(json) = serde_json::to_string_pretty(list) {
        let _ = std::fs::write(p, json);
    }
}

pub fn now() -> String {
    chrono::Utc::now().to_rfc3339()
}

impl StudioState {
    pub fn new(initial: Option<PathBuf>) -> Arc<Self> {
        let (ws_tx, _) = broadcast::channel(1024);
        let repos = load_repos();
        let prefs = load_preferences();
        let active = initial.or_else(|| {
            let mut sorted = repos.clone();
            sorted.sort_by(|a, b| b.last_opened.cmp(&a.last_opened));
            sorted.first().map(|r| PathBuf::from(&r.path))
        });
        let st = Arc::new(Self {
            repos: RwLock::new(repos),
            active: RwLock::new(active.clone()),
            jobs: RwLock::new(Vec::new()),
            cancels: Mutex::new(HashMap::new()),
            app_servers: Mutex::new(HashMap::new()),
            lang_pref: RwLock::new(prefs.lang),
            ws_tx,
            watcher: Mutex::new(None),
        });
        if let Some(a) = active {
            let st2 = st.clone();
            tokio::spawn(async move {
                let _ = st2.register(&a).await;
                st2.watch(&a).await;
            });
        }
        st
    }

    pub async fn set_lang_pref(&self, pref: Option<Lang>) -> Lang {
        *self.lang_pref.write().await = pref;
        save_preferences(&Preferences { lang: pref });
        let lang = apply_lang_pref(pref);
        self.broadcast(WsEvent::PreferencesChanged { lang, lang_pref: pref });
        lang
    }

    pub fn current_lang(&self) -> Lang {
        current_lang()
    }

    pub fn broadcast(&self, ev: WsEvent) {
        let _ = self.ws_tx.send(ev);
    }

    /// リポジトリを登録する（git リポジトリでなくても登録できるが、警告用に remote を記録）。
    pub async fn register(&self, path: &Path) -> Result<RepoEntry> {
        if !path.is_dir() {
            if is_ja() {
                bail!("フォルダが見つかりません: {}", path.display());
            } else {
                bail!("Folder not found: {}", path.display());
            }
        }
        let canonical = path.canonicalize()?;
        let git = git_remote(&canonical);
        let mut repos = self.repos.write().await;
        let p = canonical.display().to_string();
        let entry = match repos.iter_mut().find(|r| r.path == p) {
            Some(r) => {
                r.last_opened = Some(now());
                r.remote = git.remote.clone().or(r.remote.clone());
                r.clone()
            }
            None => {
                let e = RepoEntry {
                    path: p.clone(),
                    name: canonical.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
                    remote: git.remote,
                    added_at: now(),
                    last_opened: Some(now()),
                };
                repos.push(e.clone());
                e
            }
        };
        save_repos(&repos);
        drop(repos);
        self.broadcast(WsEvent::ReposChanged);
        Ok(entry)
    }

    pub async fn unregister(&self, path: &str) {
        let mut repos = self.repos.write().await;
        repos.retain(|r| r.path != path);
        save_repos(&repos);
        drop(repos);
        let mut active = self.active.write().await;
        if active.as_ref().is_some_and(|a| a.display().to_string() == path) {
            *active = None;
        }
        drop(active);
        if let Some(mut s) = self.app_servers.lock().await.remove(Path::new(path)) {
            s.stop().await;
        }
        self.broadcast(WsEvent::ReposChanged);
    }

    pub async fn activate(&self, path: &Path) -> Result<()> {
        let entry = self.register(path).await?;
        *self.active.write().await = Some(PathBuf::from(&entry.path));
        self.watch(Path::new(&entry.path)).await;
        Ok(())
    }

    /// `.cc-e2e/` の変更を監視し、外部エディタでの変更も UI に反映する。
    pub async fn watch(&self, repo: &Path) {
        let tx = self.ws_tx.clone();
        let repo_s = repo.display().to_string();
        let ws_dir = repo.join(".cc-e2e");
        let _ = std::fs::create_dir_all(&ws_dir);
        let last = Arc::new(std::sync::Mutex::new(std::time::Instant::now() - std::time::Duration::from_secs(5)));
        let watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
            if let Ok(ev) = res {
                if ev.paths.iter().any(|p| p.extension().is_some_and(|e| e == "cc-e2e-tmp")) {
                    return;
                }
                // 連続した変更はまとめて 1 回だけ通知する
                if let Ok(mut l) = last.lock() {
                    if l.elapsed() < std::time::Duration::from_millis(300) {
                        return;
                    }
                    *l = std::time::Instant::now();
                }
                let _ = tx.send(WsEvent::WorkspaceChanged { repo: repo_s.clone() });
            }
        });
        if let Ok(mut w) = watcher
            && w.watch(&ws_dir, RecursiveMode::Recursive).is_ok() {
                *self.watcher.lock().await = Some(w);
            }
    }

    // ───── ジョブ ─────

    pub async fn create_job(&self, kind: &str, repo: Option<&Path>, title: impl Into<String>, flow_id: Option<String>) -> (String, Arc<AtomicBool>) {
        let id = uuid::Uuid::new_v4().to_string();
        let job = Job {
            id: id.clone(),
            kind: kind.into(),
            repo: repo.map(|r| r.display().to_string()),
            title: title.into(),
            status: JobStatus::Running,
            started_at: now(),
            finished_at: None,
            logs: vec![],
            result: None,
            error: None,
            cost_usd: None,
            flow_id,
        };
        let mut jobs = self.jobs.write().await;
        jobs.insert(0, job.clone());
        jobs.truncate(MAX_JOBS);
        drop(jobs);
        let cancel = Arc::new(AtomicBool::new(false));
        self.cancels.lock().await.insert(id.clone(), cancel.clone());
        self.broadcast(WsEvent::Job(job));
        (id, cancel)
    }

    pub async fn job_log(&self, id: &str, level: &str, message: impl Into<String>) {
        let log = JobLog { at: now(), level: level.into(), message: message.into() };
        let mut jobs = self.jobs.write().await;
        if let Some(j) = jobs.iter_mut().find(|j| j.id == id) {
            if j.logs.len() >= MAX_JOB_LOGS {
                j.logs.remove(0);
            }
            j.logs.push(log.clone());
        }
        drop(jobs);
        self.broadcast(WsEvent::JobLog { job_id: id.into(), log });
    }

    pub async fn finish_job(&self, id: &str, result: Result<Value, String>, cost: Option<f64>) {
        let mut jobs = self.jobs.write().await;
        let mut snapshot = None;
        let cancelled = self.cancels.lock().await.remove(id).is_some_and(|c| c.load(std::sync::atomic::Ordering::Relaxed));
        if let Some(j) = jobs.iter_mut().find(|j| j.id == id) {
            j.finished_at = Some(now());
            j.cost_usd = cost;
            match result {
                Ok(v) => {
                    j.status = if cancelled { JobStatus::Cancelled } else { JobStatus::Succeeded };
                    j.result = Some(v);
                }
                Err(e) => {
                    j.status = if cancelled { JobStatus::Cancelled } else { JobStatus::Failed };
                    j.error = Some(e);
                }
            }
            snapshot = Some(j.clone());
        }
        drop(jobs);
        if let Some(j) = snapshot {
            self.broadcast(WsEvent::Job(j));
        }
    }

    pub async fn cancel_job(&self, id: &str) -> bool {
        match self.cancels.lock().await.get(id) {
            Some(c) => {
                c.store(true, std::sync::atomic::Ordering::Relaxed);
                true
            }
            None => false,
        }
    }

    pub async fn stop_all_servers(&self) {
        let mut servers = self.app_servers.lock().await;
        for (_, mut s) in servers.drain() {
            s.stop().await;
        }
    }
}

fn git_remote(repo: &Path) -> GitInfo {
    let out = std::process::Command::new("git").args(["remote", "get-url", "origin"]).current_dir(repo).output();
    GitInfo {
        remote: out.ok().filter(|o| o.status.success()).map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string()).filter(|s| !s.is_empty()),
        ..Default::default()
    }
}
