// プロジェクト設定（.cc-e2e/config.json）・ランタイム・スナップショット・言語設定。
import { useEffect, useState } from 'react';
import { Globe, History, KeyRound, Save } from 'lucide-react';
import { api } from '../lib/api';
import { refreshWorkspace, setLanguage, startJob } from '../lib/actions';
import { LANGUAGES, useI18n } from '../lib/i18n';
import { confirmDialog, toast, useStore } from '../lib/store';
import type { LangPref, ProjectConfig, RuntimeInfo, Snapshot } from '../lib/types';
import { fmtAgo } from '../lib/steps';
import { Button, Spinner } from './ui';

const field = 'w-full rounded-md border border-line-strong bg-ink-0 px-2.5 py-1.5 text-[13px] outline-none focus:border-steel';

export function Settings() {
  const { lang, langPref, t } = useI18n();
  const repo = useStore((s) => s.repo)!;
  const ws = useStore((s) => s.ws);
  const jobs = useStore((s) => s.jobs);
  const [cfg, setCfg] = useState<ProjectConfig | null>(null);
  const [rt, setRt] = useState<RuntimeInfo | null>(null);
  const [snaps, setSnaps] = useState<Snapshot[]>([]);
  const installing = jobs.some((j) => j.kind === 'setup' && j.status === 'running');

  useEffect(() => {
    if (ws && !cfg) {
      const c = { ...ws.config };
      // 起動コマンドが未設定なら AI 解析の案を初期値にする
      if (!c.start && ws.profile?.start) c.start = ws.profile.start;
      setCfg(c);
    }
  }, [ws, cfg]);
  useEffect(() => {
    api.snapshots(repo).then(setSnaps).catch(() => {});
  }, [repo, ws]);
  useEffect(() => {
    if (!installing) api.runtime().then(setRt).catch(() => {});
  }, [installing, lang]);

  if (!cfg) return null;
  const set = (patch: Partial<ProjectConfig>) => setCfg({ ...cfg, ...patch });
  const start = cfg.start ?? { command: '', ready_path: '/', env: {}, port: null };
  const save = async () => {
    try {
      const c = { ...cfg, start: cfg.start && cfg.start.command.trim() ? cfg.start : null, base_url: cfg.base_url?.trim() || null };
      await api.saveConfig(repo, c);
      await refreshWorkspace();
      toast(t('settings.configSaved'), 'success');
    } catch (e) {
      toast(String((e as Error).message), 'error');
    }
  };

  return (
    <div className="h-full overflow-auto">
      <div className="mx-auto flex max-w-3xl flex-col gap-10 px-8 py-8">
        <section>
          <h2 className="flex items-center gap-2 text-[16px] font-semibold"><Globe size={16} />{t('settings.general')}</h2>
          <p className="mt-1 text-[12.5px] text-mute">{t('settings.generalDesc')}</p>
          <div className="mt-4 max-w-xs">
            <Label title={t('settings.language')} hint={t('settings.languageHint')}>
              <select className={field} value={langPref} onChange={(e) => setLanguage(e.target.value as LangPref)}>
                <option value="auto">{t('lang.auto')}</option>
                {LANGUAGES.map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}
              </select>
            </Label>
          </div>
        </section>

        <section>
          <h2 className="text-[16px] font-semibold">{t('settings.appStartup')}</h2>
          <p className="mt-1 text-[12.5px] text-mute">{t('settings.appStartupDesc')}</p>
          <div className="mt-4 space-y-4">
            <Label title={t('settings.baseUrl')} hint={t('settings.baseUrlHint')}>
              <input className={field} value={cfg.base_url ?? ''} onChange={(e) => set({ base_url: e.target.value })} placeholder="http://localhost:3000" />
            </Label>
            <Label title={t('settings.startCmd')} hint={t('settings.startCmdHint')}>
              <input className={`${field} font-mono`} value={start.command} onChange={(e) => set({ start: { ...start, command: e.target.value } })} placeholder="npm run dev -- --port $PORT" />
            </Label>
            <div className="grid grid-cols-3 gap-3">
              <Label title={t('settings.readyPath')}><input className={`${field} font-mono`} value={start.ready_path} onChange={(e) => set({ start: { ...start, ready_path: e.target.value } })} /></Label>
              <Label title={t('settings.fixedPort')} hint={t('settings.fixedPortHint')}><input className={`${field} font-mono`} value={start.port ?? ''} onChange={(e) => set({ start: { ...start, port: e.target.value ? Number(e.target.value) : null } })} /></Label>
              <Label title={t('settings.cwd')} hint={t('settings.cwdHint')}><input className={`${field} font-mono`} value={start.cwd ?? ''} onChange={(e) => set({ start: { ...start, cwd: e.target.value || null } })} placeholder="." /></Label>
            </div>
          </div>
        </section>

        <section>
          <h2 className="text-[16px] font-semibold">{t('settings.runAndAi')}</h2>
          <div className="mt-4 grid grid-cols-2 gap-4">
            <Label title={t('settings.actModel')} hint={t('settings.actModelHint')}>
              <input className={`${field} font-mono`} value={cfg.act_model ?? ''} onChange={(e) => set({ act_model: e.target.value || null })} placeholder="sonnet" />
            </Label>
            <Label title={t('settings.authorModel')} hint={t('settings.authorModelHint')}>
              <input className={`${field} font-mono`} value={cfg.author_model ?? ''} onChange={(e) => set({ author_model: e.target.value || null })} placeholder={t('settings.claudeDefault')} />
            </Label>
            <Label title={t('settings.stepTimeout')}><input type="number" className={`${field} font-mono`} value={cfg.step_timeout_ms} onChange={(e) => set({ step_timeout_ms: Number(e.target.value) })} /></Label>
            <Label title={t('settings.maxActRounds')} hint={t('settings.maxActRoundsHint')}><input type="number" className={`${field} font-mono`} value={cfg.max_act_rounds} onChange={(e) => set({ max_act_rounds: Number(e.target.value) })} /></Label>
            <Label title={t('settings.browserLocale')} hint={t('settings.browserLocaleHint')}><input className={`${field} font-mono`} value={cfg.locale ?? ''} onChange={(e) => set({ locale: e.target.value || null })} /></Label>
            <label className="flex items-center gap-2 pt-6 text-[13px]">
              <input type="checkbox" checked={cfg.headless} onChange={(e) => set({ headless: e.target.checked })} className="accent-[var(--color-steel)]" />
              {t('settings.headless')}
            </label>
          </div>
          <div className="mt-5"><Button variant="primary" icon={<Save size={13} />} onClick={save}>{t('settings.saveConfig')}</Button></div>
        </section>

        <Secrets repo={repo} />

        <section>
          <h2 className="text-[16px] font-semibold">{t('settings.runtime')}</h2>
          {rt ? (
            <dl className="mt-3 grid grid-cols-[140px_1fr] gap-y-1.5 text-[12.5px]">
              <dt className="text-mute">claude</dt><dd className={rt.claude.available ? '' : 'text-fail'}>{rt.claude.version ?? t('settings.claudeMissing')}</dd>
              <dt className="text-mute">Node.js</dt><dd className={rt.runtime.node ? '' : 'text-fail'}>{rt.runtime.node ?? t('common.notFound')}</dd>
              <dt className="text-mute">Playwright</dt><dd>{rt.runtime.playwright_version ?? t('overview.step1.notInstalled')}</dd>
              <dt className="text-mute">{t('settings.browser')}</dt><dd>{rt.runtime.chromium_installed ? t('settings.chromiumBundled') : rt.runtime.chrome_available ? 'Google Chrome' : t('overview.step1.notInstalled')}</dd>
              <dt className="text-mute">{t('settings.runtimeDir')}</dt><dd className="font-mono text-[11.5px] text-mute">{rt.runtime.runtime_dir}</dd>
            </dl>
          ) : <Spinner className="mt-3 text-mute" />}
          <div className="mt-3 flex gap-2">
            <Button variant="subtle" disabled={installing} icon={installing ? <Spinner size={12} /> : undefined} onClick={() => startJob(api.installRuntime(false))}>{t('settings.installPlaywright')}</Button>
            <Button variant="subtle" disabled={installing} onClick={() => startJob(api.installRuntime(true))}>{t('settings.installChromium')}</Button>
          </div>
        </section>

        <section>
          <h2 className="flex items-center gap-2 text-[16px] font-semibold"><History size={16} />{t('settings.snapshots')}</h2>
          <p className="mt-1 text-[12.5px] text-mute">{t('settings.snapshotsDesc')}</p>
          <ul className="mt-3 divide-y divide-line rounded-md border border-line">
            {snaps.length === 0 && <li className="p-3 text-[12px] text-mute">{t('settings.noSnapshots')}</li>}
            {snaps.map((s) => (
              <li key={s.id} className="flex items-center gap-3 px-3 py-2 text-[12.5px]">
                <div className="min-w-0 flex-1">
                  <div className="truncate">{s.title}</div>
                  <div className="truncate font-mono text-[11px] text-mute">{s.files.map((f) => f.rel_path).join(', ')}</div>
                </div>
                <span className="shrink-0 text-[11px] text-mute">{fmtAgo(s.created_at)}</span>
                <Button size="sm" variant="ghost" onClick={async () => {
                  if (!(await confirmDialog({
                    title: t('settings.rollbackTitle', { title: s.title }),
                    body: t('settings.rollbackBody', { files: s.files.map((f) => f.rel_path).join(', ') }),
                    confirmLabel: t('common.restore'),
                  }))) return;
                  await api.rollback(repo, s.id);
                  await refreshWorkspace();
                  toast(t('common.restored'), 'success');
                }}>{t('common.restore')}</Button>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}

function Label({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-[12.5px] font-semibold text-fg-2">{title}</span>
      {children}
      {hint && <span className="mt-1 block text-[11.5px] text-mute">{hint}</span>}
    </label>
  );
}

function Secrets({ repo }: { repo: string }) {
  const { t } = useI18n();
  const ws = useStore((s) => s.ws);
  const [items, setItems] = useState<{ name: string; stored: boolean; in_env: boolean; used_by: string[] }[]>([]);
  const [edit, setEdit] = useState<Record<string, string>>({});
  const [newName, setNewName] = useState('');
  const load = () => api.secrets(repo).then(setItems).catch(() => {});
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repo, ws]);
  const save = async (values: Record<string, string | null>) => {
    try {
      await api.saveSecrets(repo, values);
      setEdit({});
      await load();
      toast(t('settings.secretsSaved'), 'success');
    } catch (e) {
      toast(String((e as Error).message), 'error');
    }
  };
  const pending = Object.entries(edit).filter(([, v]) => v !== '');
  const anyMissing = items.some((it) => it.used_by.length > 0 && !it.stored && !it.in_env);
  return (
    <section style={{ order: anyMissing ? -1 : 0 }}>
      <h2 className="flex items-center gap-2 text-[16px] font-semibold"><KeyRound size={16} />{t('settings.secrets')}</h2>
      <p className="mt-1 text-[12.5px] text-mute">
        {t('settings.secretsDescPrefix')}<span className="font-mono text-fg-2">{'${env.NAME}'}</span>{t('settings.secretsDescSuffix')}
      </p>
      <ul className="mt-3 divide-y divide-line rounded-md border border-line">
        {items.length === 0 && <li className="p-3 text-[12px] text-mute">{t('settings.noSecrets')}</li>}
        {items.map((it) => (
          <li key={it.name} className="flex items-center gap-3 px-3 py-2 text-[12.5px]">
            <div className="w-48 shrink-0">
              <div className="font-mono">{it.name}</div>
              <div className="truncate text-[11px] text-mute">{it.used_by.length ? it.used_by.join(', ') : t('settings.unusedSecret')}</div>
            </div>
            <input type="password" autoComplete="off" value={edit[it.name] ?? ''} onChange={(e) => setEdit({ ...edit, [it.name]: e.target.value })}
              placeholder={it.stored ? t('settings.secretStoredPlaceholder') : it.in_env ? t('settings.secretEnvPlaceholder') : t('settings.secretUnsetPlaceholder')} className={`${field} font-mono`} />
            <span className={`w-16 shrink-0 text-right text-[11px] ${it.stored || it.in_env ? 'text-pass' : 'text-fail'}`}>{it.stored ? t('settings.secretStored') : it.in_env ? t('settings.secretEnv') : t('settings.secretUnset')}</span>
            {it.stored && <Button size="sm" variant="ghost" onClick={() => save({ [it.name]: null })}>{t('common.delete')}</Button>}
          </li>
        ))}
      </ul>
      <div className="mt-3 flex gap-2">
        <input value={newName} onChange={(e) => setNewName(e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '_'))} placeholder={t('settings.newSecretPlaceholder')} className={`${field} w-64 font-mono`} />
        <Button variant="ghost" disabled={!newName} onClick={() => { setItems([...items, { name: newName, stored: false, in_env: false, used_by: [] }]); setNewName(''); }}>{t('common.add')}</Button>
        <div className="flex-1" />
        <Button variant="primary" icon={<Save size={13} />} disabled={pending.length === 0} onClick={() => save(Object.fromEntries(pending))}>{t('settings.saveSecrets')}</Button>
      </div>
    </section>
  );
}
