// フロー YAML のエディタ。折り返し切替・lint 下線・クリック可能なステップガター・
// ルート/変数/シークレット認識 DSL 補完・カーソル/選択範囲同期・コメント切替を持つ。
import { useEffect, useRef } from 'react';
import { Compartment, EditorState, RangeSet, StateEffect, StateField, type Extension } from '@codemirror/state';
import {
  Decoration, type DecorationSet, EditorView, GutterMarker, drawSelection, gutter, highlightActiveLine,
  highlightActiveLineGutter, keymap, lineNumbers, placeholder as cmPlaceholder,
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab, moveLineDown, moveLineUp, toggleLineComment } from '@codemirror/commands';
import { searchKeymap, highlightSelectionMatches } from '@codemirror/search';
import { autocompletion, snippetCompletion, type Completion, type CompletionContext, type CompletionResult } from '@codemirror/autocomplete';
import { HighlightStyle, bracketMatching, indentOnInput, syntaxHighlighting } from '@codemirror/language';
import { lintGutter, setDiagnostics, type Diagnostic as CmDiagnostic } from '@codemirror/lint';
import { yaml } from '@codemirror/lang-yaml';
import { tags as t } from '@lezer/highlight';
import { t as tr, type MessageKey } from '../lib/i18n';

export interface LineMarker { line: number; color: string; running?: boolean; title?: string; stepIndex?: number }
export interface LineDiag { line: number; severity: 'error' | 'warning' | 'info'; message: string }
export interface CursorInfo {
  line: number;
  col: number;
  selectionText: string;
  selectionLines: [number, number] | null;
}
export interface CompletionHints {
  routes: string[];
  vars: string[];
  secrets: string[];
}

const highlight = HighlightStyle.define([
  { tag: [t.propertyName, t.definition(t.propertyName)], color: '#8fc6ff' },
  { tag: [t.string, t.special(t.string)], color: '#e6edf7' },
  { tag: t.number, color: '#ffcf8a' },
  { tag: [t.bool, t.null, t.atom], color: '#c3a6ff' },
  { tag: t.comment, color: '#5b6886', fontStyle: 'italic' },
  { tag: [t.punctuation, t.separator, t.bracket, t.squareBracket, t.brace], color: '#6f7d9b' },
  { tag: t.keyword, color: '#c3a6ff' },
  { tag: t.meta, color: '#7c88a3' },
]);

const theme = EditorView.theme({
  '&': { color: '#dbe3f2' },
  '.cm-content': { padding: '10px 0', caretColor: '#5fb3ff' },
  '.cm-line': { padding: '0 14px 0 8px' },
}, { dark: true });

// ── ステップ状態のガター ──
class StepMarker extends GutterMarker {
  constructor(readonly color: string, readonly running: boolean, readonly title: string) { super(); }
  eq(o: StepMarker) { return o.color === this.color && o.running === this.running && o.title === this.title; }
  toDOM() {
    const el = document.createElement('span');
    el.className = `cm-step-marker${this.running ? ' cm-step-running' : ''}`;
    el.style.background = this.color;
    el.title = this.title;
    return el;
  }
}
const setMarkers = StateEffect.define<LineMarker[]>();
const markerField = StateField.define<RangeSet<GutterMarker>>({
  create: () => RangeSet.empty,
  update(value, tr) {
    value = value.map(tr.changes);
    for (const e of tr.effects) {
      if (e.is(setMarkers)) {
        const ranges = e.value
          .filter((m) => m.line >= 1 && m.line <= tr.state.doc.lines)
          .sort((a, b) => a.line - b.line)
          .map((m) => new StepMarker(m.color, !!m.running, m.title ?? '').range(tr.state.doc.line(m.line).from));
        value = RangeSet.of(ranges, true);
      }
    }
    return value;
  },
});

// ── 行の背景（実行中・失敗・フォーカス） ──
const setLineClasses = StateEffect.define<{ line: number; cls: string }[]>();
const lineClassField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    value = value.map(tr.changes);
    for (const e of tr.effects) {
      if (e.is(setLineClasses)) {
        const ranges = e.value
          .filter((l) => l.line >= 1 && l.line <= tr.state.doc.lines)
          .sort((a, b) => a.line - b.line)
          .map((l) => Decoration.line({ class: l.cls }).range(tr.state.doc.line(l.line).from));
        value = Decoration.set(ranges, true);
      }
    }
    return value;
  },
  provide: (f) => EditorView.decorations.from(f),
});

// ── DSL の補完（スニペット・ルート・変数・シークレット対応） ──
const STEP_COMPLETIONS: { label: string; detailKey: MessageKey; snippet: string }[] = [
  { label: 'open', detailKey: 'yaml.comp.open', snippet: 'open: /${}' },
  { label: 'act', detailKey: 'yaml.comp.act', snippet: 'act: ${}' },
  { label: 'assert', detailKey: 'yaml.comp.assert', snippet: 'assert: ${}' },
  { label: 'click', detailKey: 'yaml.comp.click', snippet: 'click: { role: button, name: ${} }' },
  { label: 'fill', detailKey: 'yaml.comp.fill', snippet: 'fill: { label: ${label}, value: "${value}" }' },
  { label: 'select', detailKey: 'yaml.comp.select', snippet: 'select: { label: ${label}, option: ${option} }' },
  { label: 'press', detailKey: 'yaml.comp.press', snippet: 'press: ${Enter}' },
  { label: 'check', detailKey: 'yaml.comp.check', snippet: 'check: { role: checkbox, name: ${} }' },
  { label: 'uncheck', detailKey: 'yaml.comp.uncheck', snippet: 'uncheck: { role: checkbox, name: ${} }' },
  { label: 'hover', detailKey: 'yaml.comp.hover', snippet: 'hover: ${}' },
  { label: 'expect', detailKey: 'yaml.comp.expect', snippet: 'expect: { role: heading, name: ${} }' },
  { label: 'wait', detailKey: 'yaml.comp.wait', snippet: 'wait: { text: ${} }' },
  { label: 'screenshot', detailKey: 'yaml.comp.screenshot', snippet: 'screenshot: ${name}' },
  { label: 'scroll', detailKey: 'yaml.comp.scroll', snippet: 'scroll: ${}' },
];
const LOCATOR_KEYS = ['role', 'name', 'label', 'placeholder', 'text', 'testId', 'alt', 'title', 'css', 'exact', 'nth', 'within', 'value', 'option', 'key', 'url', 'hasText', 'contains', 'count', 'hidden', 'visible', 'enabled', 'checked'];
const ROLES = ['button', 'link', 'textbox', 'checkbox', 'radio', 'combobox', 'heading', 'tab', 'menuitem', 'dialog', 'row', 'cell', 'listitem', 'status', 'alert', 'navigation', 'region', 'searchbox', 'switch', 'option', 'img'];
const TOP_KEYS = ['title', 'description', 'tags', 'priority', 'start', 'viewport', 'vars', 'steps'];

function makeDslComplete(hintsRef: React.MutableRefObject<CompletionHints>) {
  return (ctx: CompletionContext): CompletionResult | null => {
    const line = ctx.state.doc.lineAt(ctx.pos);
    const before = line.text.slice(0, ctx.pos - line.from);

    // 1. 変数・シークレット補完: `${...`
    const varMatch = before.match(/\$\{([\w.]*)$/);
    if (varMatch) {
      const hints = hintsRef.current;
      const options: Completion[] = [
        ...hints.vars.map((v) => ({ label: v, detail: tr('yaml.comp.var'), apply: `${v}}`, type: 'variable' })),
        ...hints.secrets.map((s) => ({ label: `env.${s}`, detail: tr('yaml.comp.secret'), apply: `env.${s}}`, type: 'constant' })),
      ];
      if (options.length > 0) {
        return { from: ctx.pos - varMatch[1].length, options };
      }
    }

    // 2. ルート補完: `open: /...` または `url: /...` または `start: /...`
    const routeMatch = before.match(/(?:open|url|start):\s*([^\s},]*)$/);
    if (routeMatch && hintsRef.current.routes.length > 0) {
      return {
        from: ctx.pos - routeMatch[1].length,
        options: hintsRef.current.routes.map((r) => ({ label: r, detail: tr('yaml.comp.route'), type: 'text' })),
      };
    }

    // 3. ステップキーワード（スニペット補完）
    const stepStart = before.match(/^\s*-\s+(\w*)$/);
    if (stepStart) {
      return {
        from: ctx.pos - stepStart[1].length,
        options: STEP_COMPLETIONS.map((c) => snippetCompletion(c.snippet, { label: c.label, detail: tr(c.detailKey), type: 'keyword' })),
      };
    }

    // 4. ロール値
    const role = before.match(/role:\s*(\w*)$/);
    if (role) return { from: ctx.pos - role[1].length, options: ROLES.map((r) => ({ label: r, type: 'enum' })) };

    // 5. ロケーターキー
    const inBrace = before.match(/[{,]\s*(\w*)$/);
    if (inBrace) return { from: ctx.pos - inBrace[1].length, options: LOCATOR_KEYS.map((k) => ({ label: k, type: 'property', apply: `${k}: ` })) };

    // 6. トップレベルキー
    const top = before.match(/^(\w*)$/);
    if (top && ctx.explicit) return { from: line.from, options: TOP_KEYS.map((k) => ({ label: k, type: 'property', apply: `${k}: ` })) };

    return null;
  };
}

export interface YamlEditorHandle {
  view: EditorView | null;
}

export function YamlEditor({
  value, onChange, diagnostics, markers, lineClasses, wordWrap = true, completionHints,
  onSave, onRun, onRunStrict, onInlineEdit, onCursorChange, onGutterClick, focusLine, handleRef, readOnly,
}: {
  value: string; onChange: (v: string) => void; diagnostics: LineDiag[]; markers: LineMarker[]; lineClasses: { line: number; cls: string }[];
  wordWrap?: boolean;
  completionHints?: CompletionHints;
  onSave?: () => void; onRun?: () => void; onRunStrict?: () => void; onInlineEdit?: () => void;
  onCursorChange?: (info: CursorInfo) => void;
  onGutterClick?: (line: number) => void;
  focusLine?: { line: number; nonce: number } | null;
  handleRef?: React.MutableRefObject<YamlEditorHandle>; readOnly?: boolean;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const wrapComp = useRef(new Compartment());
  const hintsRef = useRef<CompletionHints>(completionHints ?? { routes: [], vars: [], secrets: [] });
  hintsRef.current = completionHints ?? { routes: [], vars: [], secrets: [] };
  const cb = useRef({ onChange, onSave, onRun, onRunStrict, onInlineEdit, onCursorChange, onGutterClick });
  cb.current = { onChange, onSave, onRun, onRunStrict, onInlineEdit, onCursorChange, onGutterClick };

  useEffect(() => {
    const ext: Extension[] = [
      lineNumbers(),
      gutter({
        class: 'cm-step-gutter',
        markers: (v) => v.state.field(markerField),
        domEventHandlers: {
          mousedown(v, line) {
            const lineNum = v.state.doc.lineAt(line.from).number;
            cb.current.onGutterClick?.(lineNum);
            return false;
          },
        },
      }),
      lintGutter(),
      history(),
      drawSelection(),
      indentOnInput(),
      bracketMatching(),
      highlightActiveLine(),
      highlightActiveLineGutter(),
      highlightSelectionMatches(),
      yaml(),
      syntaxHighlighting(highlight),
      theme,
      wrapComp.current.of(wordWrap ? EditorView.lineWrapping : []),
      markerField,
      lineClassField,
      autocompletion({ override: [makeDslComplete(hintsRef)], icons: false }),
      cmPlaceholder('title: …\nsteps:\n  - open: /'),
      EditorState.tabSize.of(2),
      EditorState.readOnly.of(!!readOnly),
      keymap.of([
        { key: 'Mod-s', run: () => (cb.current.onSave?.(), true) },
        { key: 'Mod-Enter', run: () => (cb.current.onRun?.(), true) },
        { key: 'Mod-Shift-Enter', run: () => (cb.current.onRunStrict?.(), true) },
        { key: 'Mod-k', run: () => (cb.current.onInlineEdit?.(), true) },
        { key: 'Mod-/', run: toggleLineComment },
        { key: 'Alt-ArrowUp', run: moveLineUp },
        { key: 'Alt-ArrowDown', run: moveLineDown },
        indentWithTab,
        ...defaultKeymap,
        ...historyKeymap,
        ...searchKeymap,
      ]),
      EditorView.updateListener.of((u) => {
        if (u.docChanged) cb.current.onChange(u.state.doc.toString());
        if (u.selectionSet || u.docChanged) {
          const sel = u.state.selection.main;
          const headLine = u.state.doc.lineAt(sel.head);
          const fromLine = u.state.doc.lineAt(sel.from).number;
          const toLine = u.state.doc.lineAt(sel.to).number;
          cb.current.onCursorChange?.({
            line: headLine.number,
            col: sel.head - headLine.from + 1,
            selectionText: sel.empty ? '' : u.state.sliceDoc(sel.from, sel.to),
            selectionLines: sel.empty ? null : [fromLine, toLine],
          });
        }
      }),
    ];
    view.current = new EditorView({ parent: host.current!, state: EditorState.create({ doc: value, extensions: ext }) });
    if (handleRef) handleRef.current.view = view.current;
    return () => {
      view.current?.destroy();
      view.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 行の折り返し切替
  useEffect(() => {
    view.current?.dispatch({ effects: wrapComp.current.reconfigure(wordWrap ? EditorView.lineWrapping : []) });
  }, [wordWrap]);

  // 外部からの変更（AI の適用・ファイル監視・ステップ操作）をエディタへ反映する
  useEffect(() => {
    const v = view.current;
    if (v && v.state.doc.toString() !== value) {
      v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: value } });
    }
  }, [value]);

  useEffect(() => {
    const v = view.current;
    if (!v) return;
    const doc = v.state.doc;
    const diags: CmDiagnostic[] = diagnostics
      .filter((d) => d.line >= 1 && d.line <= doc.lines)
      .map((d) => {
        const l = doc.line(d.line);
        const indent = l.text.length - l.text.trimStart().length;
        return { from: l.from + indent, to: Math.max(l.from + indent, l.to), severity: d.severity, message: d.message };
      });
    v.dispatch(setDiagnostics(v.state, diags));
  }, [diagnostics, value]);

  useEffect(() => {
    view.current?.dispatch({ effects: setMarkers.of(markers) });
  }, [markers, value]);

  useEffect(() => {
    view.current?.dispatch({ effects: setLineClasses.of(lineClasses) });
  }, [lineClasses, value]);

  useEffect(() => {
    const v = view.current;
    if (!v || !focusLine || focusLine.line < 1 || focusLine.line > v.state.doc.lines) return;
    const l = v.state.doc.line(focusLine.line);
    v.dispatch({ selection: { anchor: l.from }, effects: EditorView.scrollIntoView(l.from, { y: 'center' }) });
    v.focus();
  }, [focusLine]);

  return <div ref={host} className="h-full overflow-hidden" />;
}
