// リプレイキャッシュ確認モーダル & Playwright 書き出しプレビューモーダル。
import { useEffect, useState } from 'react';
import {
  AlertTriangle, Check, ClipboardCopy, Database, Eraser, FileCode2, Lock, Save, Trash2, Wand2, X,
} from 'lucide-react';
import { api } from '../lib/api';
import { currentText, refreshWorkspace, saveFlow } from '../lib/actions';
import { useI18n } from '../lib/i18n';
import { setState, toast, useStore } from '../lib/store';
import type { FlowCache } from '../lib/types';
import { describeStep, fmtAgo, keywordLabel } from '../lib/steps';
import { Button, Pill, Spinner } from './ui';

export function CacheModal() {
  const { t } = useI18n();
  const flowId = useStore((s) => s.cacheModalFlowId);
  const repo = useStore((s) => s.repo);
  const entry = useStore((s) => (flowId ? s.ws?.flows.find((f) => f.id === flowId) : undefined));
  const [cache, setCache] = useState<FlowCache | null>(null);
  const [loading, setLoading] = useState(false);

  const load = () => {
    if (!repo || !flowId) return;
    setLoading(true);
    api.cache(repo, flowId).then(setCache).catch(() => setCache(null)).finally(() => setLoading(false));
  };

  useEffect(() => {
    if (flowId && repo) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flowId, repo]);

  useEffect(() => {
    if (!flowId) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setState({ cacheModalFlowId: null }); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [flowId]);

  if (!flowId || !repo) return null;

  const keyToStep = new Map<string, number>();
  for (const [idxStr, info] of Object.entries(entry?.cached_step_details ?? {})) {
    keyToStep.set(info.key, Number(idxStr));
  }
  const entries = Object.entries(cache?.entries ?? {});

  const removeOne = async (key: string) => {
    try {
      const next = await api.clearCache(repo, flowId, key);
      setCache(next);
      await refreshWorkspace();
    } catch (e) {
      toast(String((e as Error).message), 'error');
    }
  };
  const clearAll = async () => {
    try {
      const next = await api.clearCache(repo, flowId);
      setCache(next);
      await refreshWorkspace();
      toast(t('editor.menu.cacheCleared'), 'info');
    } catch (e) {
      toast(String((e as Error).message), 'error');
    }
  };
  const inlineStep = async (stepIndex: number) => {
    try {
      const text = currentText(flowId);
      const r = await api.inlineAct(repo, flowId, text, stepIndex);
      setState({
        cacheModalFlowId: null,
        diff: { title: t('editor.inlineTitle', { n: stepIndex + 1 }), summary: t('editor.inlineSummary'), flowId, before: text, after: r.yaml },
      });
    } catch (e) {
      toast(String((e as Error).message), 'error');
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink-0/75 p-6" onClick={() => setState({ cacheModalFlowId: null })}>
      <div className="flex max-h-[82vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-line-strong bg-ink-1 shadow-2xl shadow-black/50"
        onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={t('cacheModal.title', { id: flowId })}>
        <div className="flex items-start gap-3 border-b border-line px-4 py-3">
          <Database size={17} className="mt-0.5 shrink-0 text-tide" />
          <div className="min-w-0 flex-1">
            <div className="text-[14px] font-semibold">{t('cacheModal.title', { id: flowId })}</div>
            <p className="mt-0.5 text-[12px] text-mute">{t('cacheModal.subtitle')}</p>
          </div>
          <button type="button" onClick={() => setState({ cacheModalFlowId: null })} aria-label={t('common.close')} className="text-mute hover:text-fg"><X size={16} /></button>
        </div>

        <div className="min-h-0 flex-1 overflow-auto p-4">
          {loading ? (
            <div className="flex justify-center py-8"><Spinner className="text-mute" /></div>
          ) : entries.length === 0 ? (
            <div className="rounded-lg border border-line bg-ink-0/50 p-6 text-center text-[12.5px] text-mute">{t('cacheModal.empty')}</div>
          ) : (
            <ul className="space-y-3">
              {entries.map(([key, item]) => {
                const matchedStep = keyToStep.get(key);
                return (
                  <li key={key} className="rounded-lg border border-line bg-ink-0/70 p-3">
                    <div className="flex flex-wrap items-start gap-2">
                      <Lock size={13} className="mt-0.5 shrink-0 text-tide" />
                      <div className="min-w-0 flex-1">
                        <div className="text-[13px] font-medium text-fg">{item.instruction}</div>
                        <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-mute">
                          {matchedStep !== undefined
                            ? <Pill color="var(--color-tide)">{t('cacheModal.matchedStep', { n: matchedStep + 1 })}</Pill>
                            : <Pill color="var(--color-ember)">{t('cacheModal.orphan')}</Pill>}
                          <span>{t('cacheModal.steps', { n: item.steps.length })}</span>
                          <span>{t('cacheModal.hits', { n: item.hits })}</span>
                          {item.url_path && <span className="font-mono text-fg-2">{item.url_path}</span>}
                          {item.recorded_at && <span>{fmtAgo(item.recorded_at)}</span>}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        {matchedStep !== undefined && (
                          <Button size="sm" variant="subtle" icon={<Wand2 size={11} className="text-tide" />} onClick={() => inlineStep(matchedStep)}>
                            {t('cacheModal.inline')}
                          </Button>
                        )}
                        <Button size="sm" variant="ghost" icon={<Trash2 size={11} />} onClick={() => removeOne(key)}>
                          {t('cacheModal.clearOne')}
                        </Button>
                      </div>
                    </div>
                    {item.steps.length > 0 && (
                      <ol className="mt-2.5 space-y-1 border-t border-line/70 pt-2">
                        {item.steps.map((st, idx) => (
                          <li key={idx} className="flex items-baseline gap-2 font-mono text-[11.5px] text-fg-2">
                            <span className="w-4 shrink-0 text-right text-[10.5px] text-mute">{idx + 1}</span>
                            <span className="shrink-0 text-steel">{keywordLabel(st.kind)}</span>
                            <span className="min-w-0 break-all">{describeStep(st)}</span>
                          </li>
                        ))}
                      </ol>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-line px-4 py-2.5">
          <Button size="sm" variant="danger" icon={<Eraser size={12} />} disabled={entries.length === 0} onClick={clearAll}>
            {t('cacheModal.clearAll')}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setState({ cacheModalFlowId: null })}>{t('common.close')}</Button>
        </div>
      </div>
    </div>
  );
}

export function ExportModal() {
  const { t } = useI18n();
  const flowId = useStore((s) => s.exportModalFlowId);
  const repo = useStore((s) => s.repo);
  const drafts = useStore((s) => s.drafts);
  const [data, setData] = useState<{ code: string; warnings: string[]; coverage: number; rel_path: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [writing, setWriting] = useState(false);

  useEffect(() => {
    if (!flowId || !repo) return;
    setData(null);
    setError(null);
    const run = async () => {
      try {
        if (drafts[flowId] !== undefined) await saveFlow(flowId);
        const r = await api.exportFlow(repo, flowId, false);
        setData(r);
      } catch (e) {
        setError(String((e as Error).message));
      }
    };
    run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flowId, repo]);

  useEffect(() => {
    if (!flowId) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setState({ exportModalFlowId: null }); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [flowId]);

  if (!flowId || !repo) return null;

  const copy = async () => {
    if (!data) return;
    await navigator.clipboard.writeText(data.code);
    setCopied(true);
    toast(t('exportModal.copied'), 'success');
    setTimeout(() => setCopied(false), 1800);
  };
  const write = async () => {
    setWriting(true);
    try {
      const r = await api.exportFlow(repo, flowId, true);
      const warnings = r.warnings.length ? t('editor.exportedWarnings', { n: r.warnings.length }) : '';
      toast(t('editor.exported', { path: r.rel_path, coverage: r.coverage, warnings }), r.warnings.length ? 'info' : 'success');
      setState({ exportModalFlowId: null });
    } catch (e) {
      toast(String((e as Error).message), 'error');
    } finally {
      setWriting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink-0/75 p-6" onClick={() => setState({ exportModalFlowId: null })}>
      <div className="flex max-h-[84vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-line-strong bg-ink-1 shadow-2xl shadow-black/50"
        onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={t('exportModal.title', { id: flowId })}>
        <div className="flex items-start gap-3 border-b border-line px-4 py-3">
          <FileCode2 size={17} className="mt-0.5 shrink-0 text-steel" />
          <div className="min-w-0 flex-1">
            <div className="text-[14px] font-semibold">{t('exportModal.title', { id: flowId })}</div>
            {data && <p className="mt-0.5 text-[12px] text-mute">{t('exportModal.subtitle', { coverage: data.coverage })}</p>}
          </div>
          <button type="button" onClick={() => setState({ exportModalFlowId: null })} aria-label={t('common.close')} className="text-mute hover:text-fg"><X size={16} /></button>
        </div>

        {data && data.warnings.length > 0 && (
          <div className="border-b border-ember/30 bg-ember/10 px-4 py-2 text-[12px] text-[#ffd59a]">
            <div className="flex items-center gap-1.5 font-semibold"><AlertTriangle size={13} />{t('exportModal.warnings', { n: data.warnings.length })}</div>
            <ul className="mt-1 list-disc pl-5 text-[11.5px] opacity-90">{data.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
          </div>
        )}

        <div className="min-h-0 flex-1 overflow-auto bg-ink-0 py-3">
          {error ? (
            <div className="px-4 text-[12.5px] text-fail">{error}</div>
          ) : !data ? (
            <div className="flex justify-center py-8"><Spinner className="text-mute" /></div>
          ) : (
            <TsCodePreview code={data.code} />
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-line px-4 py-2.5">
          <Button variant="ghost" onClick={() => setState({ exportModalFlowId: null })}>{t('common.close')}</Button>
          <Button variant="subtle" icon={copied ? <Check size={13} className="text-pass" /> : <ClipboardCopy size={13} />} disabled={!data} onClick={copy}>
            {t('exportModal.copy')}
          </Button>
          <Button variant="primary" icon={<Save size={13} />} disabled={!data || writing} onClick={write}>
            {data ? t('exportModal.saveFile', { path: data.rel_path }) : t('common.save')}
          </Button>
        </div>
      </div>
    </div>
  );
}

const TS_TOKEN_RE = /(\/\/.*$|\/\*.*?\*\/|'(?:\\.|[^'])*'|"(?:\\.|[^"])*"|`(?:\\.|[^`])*`|\b(?:import|from|const|let|var|async|await|function|return|for|of|if|else|throw|new|type|true|false|null|undefined)\b|\b\d+\b)/g;

function highlightTsLine(line: string): React.ReactNode[] {
  const parts: React.ReactNode[] = [];
  let last = 0;
  for (const m of line.matchAll(TS_TOKEN_RE)) {
    const idx = m.index ?? 0;
    if (idx > last) parts.push(line.slice(last, idx));
    const tok = m[0];
    let cls = 'text-fg-2';
    if (tok.startsWith('//') || tok.startsWith('/*')) cls = 'text-[#5b6886] italic';
    else if (tok.startsWith("'") || tok.startsWith('"') || tok.startsWith('`')) cls = 'text-[#b6f2cf]';
    else if (/^\d+$/.test(tok)) cls = 'text-[#ffcf8a]';
    else cls = 'text-[#c3a6ff]';
    parts.push(<span key={idx} className={cls}>{tok}</span>);
    last = idx + tok.length;
  }
  if (last < line.length) parts.push(line.slice(last));
  return parts;
}

function TsCodePreview({ code }: { code: string }) {
  const lines = code.split('\n');
  return (
    <div className="font-mono text-[12px] leading-[1.6]">
      {lines.map((line, i) => (
        <div key={i} className="flex hover:bg-ink-1/70">
          <span className="w-11 shrink-0 pr-3 text-right text-[11px] text-[#4d5a77] select-none">{i + 1}</span>
          <span className="min-w-0 flex-1 pr-4 whitespace-pre text-fg-2">{line ? highlightTsLine(line) : ' '}</span>
        </div>
      ))}
    </div>
  );
}
