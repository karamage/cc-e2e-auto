// UI i18n foundation. Add new locales by adding a dictionary file in ./locales/ and registering it here.
import { en, type MessageKey } from './locales/en';
import { ja } from './locales/ja';
import { getState, useStore } from './store';
import type { Lang, LangPref } from './types';

export type { Lang, LangPref, MessageKey };

export const LANGUAGES: { code: Lang; label: string; short: string }[] = [
  { code: 'en', label: 'English', short: 'EN' },
  { code: 'ja', label: '日本語', short: 'JA' },
];

const DICTS: Record<Lang, Record<MessageKey, string>> = { en, ja };
const STORAGE_KEY = 'cc-e2e-lang';

export function detectBrowserLang(): Lang {
  if (typeof navigator !== 'undefined') {
    const raw = (navigator.language || (navigator.languages && navigator.languages[0]) || '').toLowerCase();
    if (raw.startsWith('ja')) return 'ja';
  }
  return 'en';
}

export function readStoredLangPref(): LangPref {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    if (v === 'ja' || v === 'en' || v === 'auto') return v;
  } catch {
    /* ignore storage errors */
  }
  return 'auto';
}

export function writeStoredLangPref(pref: LangPref) {
  try {
    localStorage.setItem(STORAGE_KEY, pref);
  } catch {
    /* ignore */
  }
}

export function resolveLang(pref: LangPref, fallback?: Lang): Lang {
  if (pref === 'ja' || pref === 'en') return pref;
  return fallback ?? detectBrowserLang();
}

export function applyDocumentLang(lang: Lang) {
  if (typeof document !== 'undefined') {
    document.documentElement.lang = lang;
  }
}

export function dateLocale(lang: Lang): string {
  return lang === 'ja' ? 'ja-JP' : 'en-US';
}

export function formatMessage(lang: Lang, key: MessageKey, params?: Record<string, string | number>): string {
  const dict = DICTS[lang] ?? DICTS.en;
  let msg = dict[key] ?? DICTS.en[key] ?? key;
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      msg = msg.replaceAll(`{${k}}`, String(v));
    }
  }
  return msg;
}

/** Translate using the current store language (safe for non-React modules like actions.ts). */
export function t(key: MessageKey, params?: Record<string, string | number>): string {
  return formatMessage(getState().lang, key, params);
}

/** React hook subscribing to language changes so components re-render immediately on switch. */
export function useI18n() {
  const lang = useStore((s) => s.lang);
  const langPref = useStore((s) => s.langPref);
  return {
    lang,
    langPref,
    t: (key: MessageKey, params?: Record<string, string | number>) => formatMessage(lang, key, params),
    dateLocale: dateLocale(lang),
  };
}
