//! リポジトリの静的スキャン（AI を使わない高速な下調べ）。
//!
//! フレームワーク・起動スクリプト・ルート（画面）・既存テストを機械的に拾う。結果は
//! UI に即時表示し、AI 解析のプロンプトにも「事実」として渡して探索コストを下げる。

use ignore::WalkBuilder;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;
use std::process::Command;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct GitInfo {
    pub remote: Option<String>,
    pub branch: Option<String>,
    pub head: Option<String>,
    pub dirty: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RouteHint {
    pub path: String,
    pub source: String,
    /// next-app / next-pages / react-router / vue-router / sveltekit / rails / express / html
    pub kind: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct RepoScan {
    pub name: String,
    pub git: GitInfo,
    pub package_manager: Option<String>,
    pub frameworks: Vec<String>,
    pub scripts: BTreeMap<String, String>,
    /// 起動コマンドの候補（優先度順）
    pub dev_commands: Vec<String>,
    pub routes: Vec<RouteHint>,
    pub existing_tests: Vec<String>,
    pub test_tools: Vec<String>,
    pub languages: BTreeMap<String, usize>,
    pub file_count: usize,
    pub top_dirs: Vec<String>,
    pub readme_excerpt: String,
}

const MAX_FILES: usize = 25_000;

pub fn scan_repo(root: &Path) -> RepoScan {
    let mut scan = RepoScan {
        name: root.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
        git: git_info(root),
        ..Default::default()
    };

    // package.json（ルートと 1 階層下のワークスペース）
    let mut deps: BTreeSet<String> = BTreeSet::new();
    for pj in package_jsons(root) {
        if let Ok(text) = std::fs::read_to_string(&pj)
            && let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) {
                let prefix = pj
                    .parent()
                    .and_then(|p| p.strip_prefix(root).ok())
                    .map(|p| p.display().to_string())
                    .filter(|s| !s.is_empty());
                if let Some(obj) = v.get("scripts").and_then(|s| s.as_object()) {
                    for (k, val) in obj {
                        let key = match &prefix {
                            Some(p) => format!("{p}:{k}"),
                            None => k.clone(),
                        };
                        scan.scripts.insert(key, val.as_str().unwrap_or_default().to_string());
                    }
                }
                for field in ["dependencies", "devDependencies"] {
                    if let Some(obj) = v.get(field).and_then(|d| d.as_object()) {
                        deps.extend(obj.keys().cloned());
                    }
                }
            }
    }
    scan.package_manager = if root.join("pnpm-lock.yaml").exists() {
        Some("pnpm".into())
    } else if root.join("bun.lock").exists() || root.join("bun.lockb").exists() {
        Some("bun".into())
    } else if root.join("yarn.lock").exists() {
        Some("yarn".into())
    } else if root.join("package-lock.json").exists() || root.join("package.json").exists() {
        Some("npm".into())
    } else {
        None
    };

    let fw_map: &[(&str, &str)] = &[
        ("next", "Next.js"),
        ("nuxt", "Nuxt"),
        ("@sveltejs/kit", "SvelteKit"),
        ("@remix-run/react", "Remix"),
        ("astro", "Astro"),
        ("vite", "Vite"),
        ("react", "React"),
        ("vue", "Vue"),
        ("svelte", "Svelte"),
        ("@angular/core", "Angular"),
        ("solid-js", "Solid"),
        ("express", "Express"),
        ("hono", "Hono"),
        ("react-router-dom", "React Router"),
        ("react-router", "React Router"),
        ("@tanstack/react-router", "TanStack Router"),
        ("vue-router", "Vue Router"),
    ];
    let mut fws: Vec<String> = Vec::new();
    for (dep, name) in fw_map {
        if deps.contains(*dep) && !fws.iter().any(|f| f == name) {
            fws.push((*name).into());
        }
    }
    if root.join("Gemfile").exists() && root.join("config/routes.rb").exists() {
        fws.push("Rails".into());
    }
    if root.join("manage.py").exists() {
        fws.push("Django".into());
    }
    scan.frameworks = fws;

    for (tool, dep) in [
        ("Playwright", "@playwright/test"),
        ("Cypress", "cypress"),
        ("Vitest", "vitest"),
        ("Jest", "jest"),
        ("Testing Library", "@testing-library/react"),
        ("e2e", "e2e"),
    ] {
        if deps.contains(dep) {
            scan.test_tools.push(tool.into());
        }
    }

    // 起動コマンド候補
    let runner = match scan.package_manager.as_deref() {
        Some("pnpm") => "pnpm",
        Some("bun") => "bun run",
        Some("yarn") => "yarn",
        _ => "npm run",
    };
    for key in ["dev", "start", "serve", "preview", "develop"] {
        if scan.scripts.contains_key(key) {
            scan.dev_commands.push(format!("{runner} {key}"));
        }
    }
    if scan.frameworks.iter().any(|f| f == "Rails") {
        scan.dev_commands.push("bin/rails server -p $PORT".into());
    }

    // ファイル走査（.gitignore を尊重）
    let route_re_jsx = Regex::new(r#"<Route[^>]*\spath=["']([^"']+)["']"#).unwrap();
    let route_re_obj = Regex::new(r#"\bpath:\s*["'](/[^"']*)["']"#).unwrap();
    let rails_re = Regex::new(r#"^\s*(get|post|resources?|root)\s+['":]?([\w/:\-]+)"#).unwrap();
    let express_re = Regex::new(r#"\b(?:app|router)\.get\(\s*["'](/[^"']*)["']"#).unwrap();
    let mut top_dirs = BTreeSet::new();
    let mut routes: Vec<RouteHint> = Vec::new();
    let walker = WalkBuilder::new(root).hidden(true).git_ignore(true).max_depth(Some(12)).build();
    for entry in walker.flatten() {
        if scan.file_count >= MAX_FILES {
            break;
        }
        let path = entry.path();
        let Ok(rel) = path.strip_prefix(root) else { continue };
        let rel_s = rel.display().to_string().replace('\\', "/");
        if rel_s.is_empty() || rel_s.starts_with("node_modules") || rel_s.starts_with(".cc-e2e") {
            continue;
        }
        if let Some(first) = rel.components().next()
            && rel.components().count() > 1 {
                top_dirs.insert(first.as_os_str().to_string_lossy().to_string());
            }
        if !entry.file_type().is_some_and(|t| t.is_file()) {
            continue;
        }
        scan.file_count += 1;
        let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
        if let Some(lang) = language_of(&ext) {
            *scan.languages.entry(lang.into()).or_default() += 1;
        }
        let fname = path.file_name().and_then(|n| n.to_str()).unwrap_or("");

        if fname.contains(".spec.") || fname.contains(".test.") || fname.contains(".e2e.") || fname.contains(".cy.") {
            if (rel_s.contains("e2e") || rel_s.contains("playwright") || rel_s.contains("cypress") || fname.contains(".e2e.") || fname.contains(".cy."))
                && scan.existing_tests.len() < 50 {
                    scan.existing_tests.push(rel_s.clone());
                }
            continue;
        }

        // Next.js app router
        if let Some(r) = next_app_route(&rel_s) {
            routes.push(RouteHint { path: r, source: rel_s.clone(), kind: "next-app".into() });
            continue;
        }
        if let Some(r) = next_pages_route(&rel_s) {
            routes.push(RouteHint { path: r, source: rel_s.clone(), kind: "next-pages".into() });
            continue;
        }
        if let Some(r) = sveltekit_route(&rel_s) {
            routes.push(RouteHint { path: r, source: rel_s.clone(), kind: "sveltekit".into() });
            continue;
        }
        if ext == "html" && !rel_s.contains("dist/") && !rel_s.contains("build/") && !rel_s.contains("coverage/") {
            let p = if fname == "index.html" {
                let parent = rel.parent().map(|p| p.display().to_string()).unwrap_or_default();
                let parent = parent.trim_start_matches("public").trim_start_matches("static").trim_start_matches('/');
                if parent.is_empty() || parent == "src" { "/".to_string() } else { format!("/{parent}/") }
            } else {
                format!("/{}", rel_s.trim_start_matches("public/").trim_start_matches("static/"))
            };
            routes.push(RouteHint { path: p, source: rel_s.clone(), kind: "html".into() });
            continue;
        }
        let is_code = matches!(ext.as_str(), "tsx" | "jsx" | "ts" | "js" | "vue" | "mjs");
        if (is_code || rel_s == "config/routes.rb") && entry.metadata().map(|m| m.len() < 400_000).unwrap_or(false) {
            let Ok(text) = std::fs::read_to_string(path) else { continue };
            if rel_s == "config/routes.rb" {
                for line in text.lines() {
                    if let Some(c) = rails_re.captures(line) {
                        let verb = &c[1];
                        let p = if verb == "root" { "/".to_string() } else { format!("/{}", c[2].trim_start_matches('/')) };
                        routes.push(RouteHint { path: p, source: rel_s.clone(), kind: "rails".into() });
                    }
                }
                continue;
            }
            for c in route_re_jsx.captures_iter(&text) {
                routes.push(RouteHint { path: c[1].to_string(), source: rel_s.clone(), kind: "react-router".into() });
            }
            if text.contains("createBrowserRouter") || text.contains("createRouter") || text.contains("routes:") || text.contains("RouterModule") {
                for c in route_re_obj.captures_iter(&text) {
                    let kind = if ext == "vue" || text.contains("vue-router") { "vue-router" } else { "router" };
                    routes.push(RouteHint { path: c[1].to_string(), source: rel_s.clone(), kind: kind.into() });
                }
            }
            if text.contains("express") || text.contains("Hono") || text.contains("http.createServer") {
                for c in express_re.captures_iter(&text) {
                    routes.push(RouteHint { path: c[1].to_string(), source: rel_s.clone(), kind: "server".into() });
                }
            }
        }
    }
    // 重複を除き、パスの短い順に並べる
    let mut seen = BTreeSet::new();
    routes.retain(|r| seen.insert(r.path.clone()));
    routes.sort_by(|a, b| a.path.len().cmp(&b.path.len()).then(a.path.cmp(&b.path)));
    routes.truncate(200);
    scan.routes = routes;
    scan.top_dirs = top_dirs.into_iter().take(40).collect();

    for readme in ["README.md", "README.ja.md", "readme.md", "README"] {
        if let Ok(t) = std::fs::read_to_string(root.join(readme)) {
            scan.readme_excerpt = t.chars().take(1500).collect();
            break;
        }
    }
    scan
}

fn package_jsons(root: &Path) -> Vec<std::path::PathBuf> {
    let mut out = Vec::new();
    if root.join("package.json").exists() {
        out.push(root.join("package.json"));
    }
    for dir in ["apps", "packages", "frontend", "web", "client"] {
        let d = root.join(dir);
        if d.join("package.json").exists() {
            out.push(d.join("package.json"));
        }
        if let Ok(rd) = std::fs::read_dir(&d) {
            for e in rd.flatten().take(30) {
                let pj = e.path().join("package.json");
                if pj.exists() {
                    out.push(pj);
                }
            }
        }
    }
    out
}

fn language_of(ext: &str) -> Option<&'static str> {
    Some(match ext {
        "ts" | "tsx" | "mts" => "TypeScript",
        "js" | "jsx" | "mjs" | "cjs" => "JavaScript",
        "vue" => "Vue",
        "svelte" => "Svelte",
        "rb" | "erb" => "Ruby",
        "py" => "Python",
        "go" => "Go",
        "rs" => "Rust",
        "php" => "PHP",
        "java" | "kt" => "JVM",
        "html" => "HTML",
        "css" | "scss" | "sass" => "CSS",
        "swift" => "Swift",
        "dart" => "Dart",
        _ => return None,
    })
}

fn normalize_segments(segs: &[&str]) -> String {
    let mut out = Vec::new();
    for s in segs {
        if s.starts_with('(') && s.ends_with(')') {
            continue; // ルートグループ
        }
        if s.starts_with('@') || s.starts_with('_') {
            return String::new(); // パラレルルート・プライベートフォルダ
        }
        if let Some(inner) = s.strip_prefix("[[...").and_then(|x| x.strip_suffix("]]")) {
            out.push(format!(":{inner}*"));
        } else if let Some(inner) = s.strip_prefix("[...").and_then(|x| x.strip_suffix(']')) {
            out.push(format!(":{inner}*"));
        } else if let Some(inner) = s.strip_prefix('[').and_then(|x| x.strip_suffix(']')) {
            out.push(format!(":{inner}"));
        } else {
            out.push((*s).to_string());
        }
    }
    format!("/{}", out.join("/"))
}

fn next_app_route(rel: &str) -> Option<String> {
    let idx = rel.find("app/")?;
    let prefix = &rel[..idx];
    if !(prefix.is_empty() || prefix.ends_with("src/") || prefix.ends_with('/')) {
        return None;
    }
    let rest = &rel[idx + 4..];
    let (dir, file) = rest.rsplit_once('/').unwrap_or(("", rest));
    if !file.starts_with("page.") {
        return None;
    }
    let segs: Vec<&str> = dir.split('/').filter(|s| !s.is_empty()).collect();
    let r = normalize_segments(&segs);
    if r.is_empty() { None } else { Some(r) }
}

fn next_pages_route(rel: &str) -> Option<String> {
    let idx = rel.find("pages/")?;
    let prefix = &rel[..idx];
    if !(prefix.is_empty() || prefix == "src/") {
        return None;
    }
    let rest = &rel[idx + 6..];
    if rest.starts_with("api/") || rest.starts_with('_') {
        return None;
    }
    let stem = rest.rsplit_once('.').filter(|(_, e)| matches!(*e, "tsx" | "jsx" | "js" | "ts"))?.0;
    let stem = stem.strip_suffix("/index").or_else(|| if stem == "index" { Some("") } else { None }).unwrap_or(stem);
    let segs: Vec<&str> = stem.split('/').filter(|s| !s.is_empty()).collect();
    let r = normalize_segments(&segs);
    if r.is_empty() { None } else { Some(r) }
}

fn sveltekit_route(rel: &str) -> Option<String> {
    let rest = rel.strip_prefix("src/routes/")?;
    let (dir, file) = rest.rsplit_once('/').unwrap_or(("", rest));
    if !file.starts_with("+page.") {
        return None;
    }
    let segs: Vec<&str> = dir.split('/').filter(|s| !s.is_empty()).collect();
    let r = normalize_segments(&segs);
    if r.is_empty() { None } else { Some(r) }
}

fn git_info(root: &Path) -> GitInfo {
    let run = |args: &[&str]| -> Option<String> {
        let out = Command::new("git").args(args).current_dir(root).output().ok()?;
        if !out.status.success() {
            return None;
        }
        let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if s.is_empty() { None } else { Some(s) }
    };
    GitInfo {
        remote: run(&["remote", "get-url", "origin"]),
        branch: run(&["rev-parse", "--abbrev-ref", "HEAD"]),
        head: run(&["rev-parse", "--short", "HEAD"]),
        dirty: run(&["status", "--porcelain"]).is_some(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn next_routes() {
        assert_eq!(next_app_route("app/page.tsx").as_deref(), Some("/"));
        assert_eq!(next_app_route("src/app/(shop)/items/[id]/page.tsx").as_deref(), Some("/items/:id"));
        assert_eq!(next_app_route("app/layout.tsx"), None);
        assert_eq!(next_pages_route("pages/index.tsx").as_deref(), Some("/"));
        assert_eq!(next_pages_route("pages/settings/index.tsx").as_deref(), Some("/settings"));
        assert_eq!(next_pages_route("pages/api/x.ts"), None);
        assert_eq!(sveltekit_route("src/routes/about/+page.svelte").as_deref(), Some("/about"));
    }

    #[test]
    fn scans_package_json_and_router() {
        let dir = tempfile::tempdir().unwrap();
        let r = dir.path();
        std::fs::write(r.join("package.json"), r#"{"scripts":{"dev":"vite"},"dependencies":{"react":"19","react-router-dom":"7"},"devDependencies":{"vite":"6"}}"#).unwrap();
        std::fs::create_dir_all(r.join("src")).unwrap();
        std::fs::write(r.join("src/App.tsx"), r#"<Route path="/settings" element={<S/>} />"#).unwrap();
        let s = scan_repo(r);
        assert!(s.frameworks.contains(&"React".to_string()));
        assert_eq!(s.dev_commands.first().map(String::as_str), Some("npm run dev"));
        assert!(s.routes.iter().any(|x| x.path == "/settings"));
    }
}
