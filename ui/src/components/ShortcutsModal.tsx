// キーボードショートカット一覧モーダル（? キーまたはステータスバーから開く）。
import { useEffect } from 'react';
import { Keyboard, X } from 'lucide-react';
import { useI18n } from '../lib/i18n';
import { setState, useStore } from '../lib/store';
import { Kbd } from './ui';

export function ShortcutsModal() {
  const { t } = useI18n();
  const open = useStore((s) => s.shortcutsOpen);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setState({ shortcutsOpen: false });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  if (!open) return null;

  const groups = [
    {
      title: t('shortcuts.cat.general'),
      items: [
        { label: t('shortcuts.palette'), keys: ['⌘', 'P'] },
        { label: t('shortcuts.sidebar'), keys: ['⌘', 'B'] },
        { label: t('shortcuts.aiPanel'), keys: ['⌘', 'L'] },
        { label: t('shortcuts.bottom'), keys: ['⌘', 'J'] },
        { label: t('shortcuts.rail'), keys: ['⌘', '\\'] },
        { label: t('shortcuts.closeTab'), keys: ['⌘', 'W'] },
        { label: t('shortcuts.switchTab'), keys: ['⌘', '1–9'] },
        { label: t('shortcuts.help'), keys: ['?'] },
      ],
    },
    {
      title: t('shortcuts.cat.editor'),
      items: [
        { label: t('shortcuts.inlineAi'), keys: ['⌘', 'K'] },
        { label: t('shortcuts.save'), keys: ['⌘', 'S'] },
        { label: t('shortcuts.comment'), keys: ['⌘', '/'] },
        { label: t('shortcuts.wrap'), keys: ['⌥', 'Z'] },
        { label: t('shortcuts.moveLine'), keys: ['⌥', '↑ / ↓'] },
      ],
    },
    {
      title: t('shortcuts.cat.run'),
      items: [
        { label: t('shortcuts.run'), keys: ['⌘', '↵'] },
        { label: t('shortcuts.runStrict'), keys: ['⌘', '⇧', '↵'] },
        { label: t('shortcuts.scrubSteps'), keys: ['←', '→'] },
      ],
    },
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink-0/75 p-6" onClick={() => setState({ shortcutsOpen: false })}>
      <div className="w-full max-w-2xl overflow-hidden rounded-xl border border-line-strong bg-ink-1 shadow-2xl shadow-black/50"
        onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={t('shortcuts.title')}>
        <div className="flex items-center gap-2.5 border-b border-line px-4 py-3">
          <Keyboard size={16} className="text-steel" />
          <h2 className="flex-1 text-[14px] font-semibold">{t('shortcuts.title')}</h2>
          <button type="button" onClick={() => setState({ shortcutsOpen: false })} aria-label={t('common.close')} className="text-mute hover:text-fg">
            <X size={16} />
          </button>
        </div>
        <div className="grid max-h-[70vh] grid-cols-1 gap-5 overflow-auto p-5 md:grid-cols-2">
          {groups.map((g) => (
            <section key={g.title}>
              <h3 className="mb-2 text-[11px] font-semibold tracking-wider text-mute uppercase">{g.title}</h3>
              <ul className="space-y-1.5">
                {g.items.map((it) => (
                  <li key={it.label} className="flex items-center justify-between gap-3 rounded-md bg-ink-0/60 px-2.5 py-1.5 text-[12.5px]">
                    <span className="text-fg-2">{it.label}</span>
                    <span className="flex shrink-0 items-center gap-1">
                      {it.keys.map((k) => <Kbd key={k}>{k}</Kbd>)}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
