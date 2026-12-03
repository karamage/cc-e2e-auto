//! Internationalization (i18n) foundation shared across core, runtime, studio, and CLI.
//!
//! Currently supports Japanese (`ja`) and English (`en`). All language-branched helpers
//! match exhaustively on [`Lang`] so adding a new locale surfaces every string at compile time.

use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicU8, Ordering};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Lang {
    Ja,
    En,
}

impl Lang {
    pub const ALL: &'static [Lang] = &[Lang::En, Lang::Ja];

    pub fn code(self) -> &'static str {
        match self {
            Lang::Ja => "ja",
            Lang::En => "en",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        let s = raw.trim().to_ascii_lowercase();
        if s.is_empty() || s == "auto" || s == "c" || s == "posix" {
            return None;
        }
        let primary = s.split(['-', '_', '.', '@']).next().unwrap_or("");
        match primary {
            "ja" | "jp" | "japanese" => Some(Lang::Ja),
            "en" | "english" => Some(Lang::En),
            _ => None,
        }
    }

    fn to_u8(self) -> u8 {
        match self {
            Lang::Ja => 1,
            Lang::En => 2,
        }
    }

    fn from_u8(v: u8) -> Option<Self> {
        match v {
            1 => Some(Lang::Ja),
            2 => Some(Lang::En),
            _ => None,
        }
    }
}

impl std::fmt::Display for Lang {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.code())
    }
}

/// Detect the system language from environment variables (and macOS user defaults).
/// Returns `Lang::Ja` for Japanese environments and `Lang::En` otherwise.
pub fn detect_system_lang() -> Lang {
    for key in ["CC_E2E_LANG", "LC_ALL", "LC_MESSAGES", "LANG"] {
        if let Ok(val) = std::env::var(key) {
            let trimmed = val.trim();
            if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("c") || trimmed.eq_ignore_ascii_case("posix") {
                continue;
            }
            return match Lang::parse(trimmed) {
                Some(l) => l,
                None => Lang::En,
            };
        }
    }
    #[cfg(target_os = "macos")]
    {
        if let Some(l) = detect_macos_lang() {
            return l;
        }
    }
    Lang::En
}

#[cfg(target_os = "macos")]
fn detect_macos_lang() -> Option<Lang> {
    let out = std::process::Command::new("defaults")
        .args(["read", "-g", "AppleLanguages"])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    // Output looks like: (\n    "ja-JP",\n    "en-US"\n)
    for line in text.lines() {
        let token = line.trim().trim_matches(|c| c == '(' || c == ')' || c == ',' || c == '"' || c == ' ');
        if token.is_empty() {
            continue;
        }
        return Some(Lang::parse(token).unwrap_or(Lang::En));
    }
    None
}

static CURRENT_LANG: AtomicU8 = AtomicU8::new(0);

/// Return the currently active language, initializing from the system locale on first use.
pub fn current_lang() -> Lang {
    if let Some(l) = Lang::from_u8(CURRENT_LANG.load(Ordering::Relaxed)) {
        return l;
    }
    let detected = detect_system_lang();
    let _ = CURRENT_LANG.compare_exchange(0, detected.to_u8(), Ordering::Relaxed, Ordering::Relaxed);
    Lang::from_u8(CURRENT_LANG.load(Ordering::Relaxed)).unwrap_or(detected)
}

/// Set the active language globally for the process.
pub fn set_lang(lang: Lang) {
    CURRENT_LANG.store(lang.to_u8(), Ordering::Relaxed);
}

/// Initialize the active language from an optional preference (`None` = auto-detect).
pub fn apply_lang_pref(pref: Option<Lang>) -> Lang {
    let resolved = pref.unwrap_or_else(detect_system_lang);
    set_lang(resolved);
    resolved
}

pub fn is_ja() -> bool {
    current_lang() == Lang::Ja
}

/// Pick a localized string for a given [`Lang`].
pub fn pick<'a>(lang: Lang, ja: &'a str, en: &'a str) -> &'a str {
    match lang {
        Lang::Ja => ja,
        Lang::En => en,
    }
}

/// Pick a localized string for the currently active language.
pub fn tr<'a>(ja: &'a str, en: &'a str) -> &'a str {
    pick(current_lang(), ja, en)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_locale_variants() {
        assert_eq!(Lang::parse("ja"), Some(Lang::Ja));
        assert_eq!(Lang::parse("ja-JP"), Some(Lang::Ja));
        assert_eq!(Lang::parse("ja_JP.UTF-8"), Some(Lang::Ja));
        assert_eq!(Lang::parse("en"), Some(Lang::En));
        assert_eq!(Lang::parse("en_US.UTF-8"), Some(Lang::En));
        assert_eq!(Lang::parse("auto"), None);
        assert_eq!(Lang::parse("fr-FR"), None);
    }

    #[test]
    fn pick_selects_expected_language() {
        assert_eq!(pick(Lang::Ja, "日本語", "English"), "日本語");
        assert_eq!(pick(Lang::En, "日本語", "English"), "English");
    }
}
