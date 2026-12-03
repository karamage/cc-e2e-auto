// プロジェクト設定（.cc-e2e/config.json）・ランタイム・スナップショット。
import { useEffect, useState } from 'react';
import { History, KeyRound, Save } from 'lucide-react';
import { api } from '../lib/api';
import { refreshWorkspace, startJob } from '../lib/actions';
import { confirmDialog, toast, useStore } from '../lib/store';
import type { ProjectConfig, RuntimeInfo, Snapshot } from '../lib/types';
import { fmtAgo } from '../lib/steps';
import { Button, Spinner } from './ui';

const field = 'w-full rounded-md border border-line-strong bg-ink-0 px-2.5 py-1.5 text-[13px] outline-none focus:border-steel';

export function Settings() {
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
  }, [installing]);

  if (!cfg) return null;
  const set = (patch: Partial<ProjectConfig>) => setCfg({ ...cfg, ...patch });
  const start = cfg.start ?? { command: '', ready_path: '/', env: {}, port: null };
  const save = async () => {
    try {
      const c = { ...cfg, start: cfg.start && cfg.start.command.trim() ? cfg.start : null, base_url: cfg.base_url?.trim() || null };
      await api.saveConfig(repo, c);
      await refreshWorkspace();
      toast('設定を保存しました', 'success');
    } catch (e) {
      toast(String((e as Error).message), 'error');
    }
  };

  return (
    <div className="h-full overflow-auto">
      <div className="mx-auto flex max-w-3xl flex-col gap-10 px-8 py-8">
        <section>
          <h2 className="text-[16px] font-semibold">アプリの起動</h2>
          <p className="mt-1 text-[12.5px] text-mute">実行のたびに使うアプリ。既に起動しているアプリの URL を入れると、起動コマンドより優先します。</p>
          <div className="mt-4 space-y-4">
            <Label title="起動済みアプリの URL" hint="例: http://localhost:3000（空なら下の起動コマンドで起動します）">
              <input className={field} value={cfg.base_url ?? ''} onChange={(e) => set({ base_url: e.target.value })} placeholder="http://localhost:3000" />
            </Label>
            <Label title="起動コマンド" hint="リポジトリのルートで sh -c で実行します。$PORT に空きポートを渡します（Vite なら npm run dev -- --port $PORT --strictPort）">
              <input className={`${field} font-mono`} value={start.command} onChange={(e) => set({ start: { ...start, command: e.target.value } })} placeholder="npm run dev -- --port $PORT" />
            </Label>
            <div className="grid grid-cols-3 gap-3">
              <Label title="待機するパス"><input className={`${field} font-mono`} value={start.ready_path} onChange={(e) => set({ start: { ...start, ready_path: e.target.value } })} /></Label>
              <Label title="固定ポート" hint="$PORT を使わない場合"><input className={`${field} font-mono`} value={start.port ?? ''} onChange={(e) => set({ start: { ...start, port: e.target.value ? Number(e.target.value) : null } })} /></Label>
              <Label title="作業ディレクトリ" hint="モノレポ用"><input className={`${field} font-mono`} value={start.cwd ?? ''} onChange={(e) => set({ start: { ...start, cwd: e.target.value || null } })} placeholder="." /></Label>
            </div>
          </div>
        </section>

        <section>
          <h2 className="text-[16px] font-semibold">実行と AI</h2>
          <div className="mt-4 grid grid-cols-2 gap-4">
            <Label title="act / assert のモデル" hint="実行中に画面を見て判断するモデル。速さ重視（既定 sonnet）">
              <input className={`${field} font-mono`} value={cfg.act_model ?? ''} onChange={(e) => set({ act_model: e.target.value || null })} placeholder="sonnet" />
            </Label>
            <Label title="作成・レビュー・解析のモデル" hint="空なら claude の既定。品質重視なら opus">
              <input className={`${field} font-mono`} value={cfg.author_model ?? ''} onChange={(e) => set({ author_model: e.target.value || null })} placeholder="（claude の既定）" />
            </Label>
            <Label title="ステップのタイムアウト（ms）"><input type="number" className={`${field} font-mono`} value={cfg.step_timeout_ms} onChange={(e) => set({ step_timeout_ms: Number(e.target.value) })} /></Label>
            <Label title="act の最大ラウンド" hint="1 つの act で AI が画面を見直す回数"><input type="number" className={`${field} font-mono`} value={cfg.max_act_rounds} onChange={(e) => set({ max_act_rounds: Number(e.target.value) })} /></Label>
            <Label title="ブラウザのロケール" hint="例: ja-JP"><input className={`${field} font-mono`} value={cfg.locale ?? ''} onChange={(e) => set({ locale: e.target.value || null })} /></Label>
            <label className="flex items-center gap-2 pt-6 text-[13px]">
              <input type="checkbox" checked={cfg.headless} onChange={(e) => set({ headless: e.target.checked })} className="accent-[var(--color-steel)]" />
              ブラウザを表示せずに実行する（headless）
            </label>
          </div>
          <div className="mt-5"><Button variant="primary" icon={<Save size={13} />} onClick={save}>設定を保存</Button></div>
        </section>

        <Secrets repo={repo} />

        <section>
          <h2 className="text-[16px] font-semibold">ランタイム</h2>
          {rt ? (
            <dl className="mt-3 grid grid-cols-[140px_1fr] gap-y-1.5 text-[12.5px]">
              <dt className="text-mute">claude</dt><dd className={rt.claude.available ? '' : 'text-fail'}>{rt.claude.version ?? '見つかりません（Claude Code をインストールしてログインしてください）'}</dd>
              <dt className="text-mute">Node.js</dt><dd className={rt.runtime.node ? '' : 'text-fail'}>{rt.runtime.node ?? '見つかりません'}</dd>
              <dt className="text-mute">Playwright</dt><dd>{rt.runtime.playwright_version ?? '未導入'}</dd>
              <dt className="text-mute">ブラウザ</dt><dd>{rt.runtime.chromium_installed ? 'Chromium（Playwright 同梱）' : rt.runtime.chrome_available ? 'Google Chrome' : '未導入'}</dd>
              <dt className="text-mute">置き場所</dt><dd className="font-mono text-[11.5px] text-mute">{rt.runtime.runtime_dir}</dd>
            </dl>
          ) : <Spinner className="mt-3 text-mute" />}
          <div className="mt-3 flex gap-2">
            <Button variant="subtle" disabled={installing} icon={installing ? <Spinner size={12} /> : undefined} onClick={() => startJob(api.installRuntime(false))}>Playwright を導入</Button>
            <Button variant="subtle" disabled={installing} onClick={() => startJob(api.installRuntime(true))}>Chromium も導入</Button>
          </div>
        </section>

        <section>
          <h2 className="flex items-center gap-2 text-[16px] font-semibold"><History size={16} />スナップショット</h2>
          <p className="mt-1 text-[12.5px] text-mute">AI の提案の適用・フローの削除の前の状態です。戻すと、そのときの内容に書き戻します。</p>
          <ul className="mt-3 divide-y divide-line rounded-md border border-line">
            {snaps.length === 0 && <li className="p-3 text-[12px] text-mute">まだありません</li>}
            {snaps.map((s) => (
              <li key={s.id} className="flex items-center gap-3 px-3 py-2 text-[12.5px]">
                <div className="min-w-0 flex-1">
                  <div className="truncate">{s.title}</div>
                  <div className="truncate font-mono text-[11px] text-mute">{s.files.map((f) => f.rel_path).join(', ')}</div>
                </div>
                <span className="shrink-0 text-[11px] text-mute">{fmtAgo(s.created_at)}</span>
                <Button size="sm" variant="ghost" onClick={async () => {
                  if (!(await confirmDialog({ title: `「${s.title}」の前に戻しますか？`, body: `${s.files.map((f) => f.rel_path).join('、')} をそのときの内容に書き戻します。`, confirmLabel: '戻す' }))) return;
                  await api.rollback(repo, s.id);
                  await refreshWorkspace();
                  toast('戻しました', 'success');
                }}>戻す</Button>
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
      toast('シークレットを保存しました', 'success');
    } catch (e) {
      toast(String((e as Error).message), 'error');
    }
  };
  const pending = Object.entries(edit).filter(([, v]) => v !== '');
  const anyMissing = items.some((it) => it.used_by.length > 0 && !it.stored && !it.in_env);
  return (
    <section style={{ order: anyMissing ? -1 : 0 }}>
      <h2 className="flex items-center gap-2 text-[16px] font-semibold"><KeyRound size={16} />シークレット</h2>
      <p className="mt-1 text-[12.5px] text-mute">
        フローの <span className="font-mono text-fg-2">{'${env.NAME}'}</span> に渡す値です。リポジトリには書かず、このマシンのツール設定（権限 600）にだけ保存します。CI では同名の環境変数を渡してください。
      </p>
      <ul className="mt-3 divide-y divide-line rounded-md border border-line">
        {items.length === 0 && <li className="p-3 text-[12px] text-mute">フローは環境変数を参照していません</li>}
        {items.map((it) => (
          <li key={it.name} className="flex items-center gap-3 px-3 py-2 text-[12.5px]">
            <div className="w-48 shrink-0">
              <div className="font-mono">{it.name}</div>
              <div className="truncate text-[11px] text-mute">{it.used_by.length ? it.used_by.join(', ') : 'どのフローも参照していません'}</div>
            </div>
            <input type="password" autoComplete="off" value={edit[it.name] ?? ''} onChange={(e) => setEdit({ ...edit, [it.name]: e.target.value })}
              placeholder={it.stored ? '登録済み（変えるときだけ入力）' : it.in_env ? 'プロセスの環境変数を使用中' : '未設定'} className={`${field} font-mono`} />
            <span className={`w-16 shrink-0 text-right text-[11px] ${it.stored || it.in_env ? 'text-pass' : 'text-fail'}`}>{it.stored ? '登録済み' : it.in_env ? '環境変数' : '未設定'}</span>
            {it.stored && <Button size="sm" variant="ghost" onClick={() => save({ [it.name]: null })}>削除</Button>}
          </li>
        ))}
      </ul>
      <div className="mt-3 flex gap-2">
        <input value={newName} onChange={(e) => setNewName(e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '_'))} placeholder="新しい名前（例: ADMIN_PASSWORD）" className={`${field} w-64 font-mono`} />
        <Button variant="ghost" disabled={!newName} onClick={() => { setItems([...items, { name: newName, stored: false, in_env: false, used_by: [] }]); setNewName(''); }}>追加</Button>
        <div className="flex-1" />
        <Button variant="primary" icon={<Save size={13} />} disabled={pending.length === 0} onClick={() => save(Object.fromEntries(pending))}>シークレットを保存</Button>
      </div>
    </section>
  );
}
