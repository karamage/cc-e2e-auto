// フロー YAML のエディタ。lint 下線・ステップ状態のガター・DSL の補完・実行中の行の強調を持つ。
import { useEffect, useRef } from 'react';
import { EditorState, RangeSet, StateEffect, StateField, type Extension } from '@codemirror/state';
import {
  Decoration, type DecorationSet, EditorView, GutterMarker, drawSelection, gutter, highlightActiveLine,
  highlightActiveLineGutter, keymap, lineNumbers, placeholder as cmPlaceholder,
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { searchKeymap, highlightSelectionMatches } from '@codemirror/search';
import { autocompletion, type CompletionContext, type CompletionResult } from '@codemirror/autocomplete';
import { HighlightStyle, bracketMatching, indentOnInput, syntaxHighlighting } from '@codemirror/language';
import { lintGutter, setDiagnostics, type Diagnostic as CmDiagnostic } from '@codemirror/lint';
import { yaml } from '@codemirror/lang-yaml';
import { tags as t } from '@lezer/highlight';
import { t as tr, type MessageKey } from '../lib/i18n';

export interface LineMarker { line: number; color: string; running?: boolean; title?: string }
export interface LineDiag { line: number; severity: 'error' | 'warning' | 'info'; message: string }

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

// ── DSL の補完 ──
const STEP_COMPLETIONS: { label: string; detailKey: MessageKey; apply: string }[] = [
  { label: 'open', detailKey: 'yaml.comp.open', apply: 'open: /' },
  { label: 'act', detailKey: 'yaml.comp.act', apply: 'act: ' },
  { label: 'assert', detailKey: 'yaml.comp.assert', apply: 'assert: ' },
  { label: 'click', detailKey: 'yaml.comp.click', apply: 'click: { role: button, name:  }' },
  { label: 'fill', detailKey: 'yaml.comp.fill', apply: 'fill: { label: , value: "" }' },
  { label: 'select', detailKey: 'yaml.comp.select', apply: 'select: { label: , option:  }' },
  { label: 'press', detailKey: 'yaml.comp.press', apply: 'press: Enter' },
  { label: 'check', detailKey: 'yaml.comp.check', apply: 'check: { role: checkbox, name:  }' },
  { label: 'uncheck', detailKey: 'yaml.comp.uncheck', apply: 'uncheck: { role: checkbox, name:  }' },
  { label: 'hover', detailKey: 'yaml.comp.hover', apply: 'hover: ' },
  { label: 'expect', detailKey: 'yaml.comp.expect', apply: 'expect: { role: heading, name:  }' },
  { label: 'wait', detailKey: 'yaml.comp.wait', apply: 'wait: { text:  }' },
  { label: 'screenshot', detailKey: 'yaml.comp.screenshot', apply: 'screenshot: ' },
  { label: 'scroll', detailKey: 'yaml.comp.scroll', apply: 'scroll: ' },
];
const LOCATOR_KEYS = ['role', 'name', 'label', 'placeholder', 'text', 'testId', 'alt', 'title', 'css', 'exact', 'nth', 'within', 'value', 'option', 'key', 'url', 'hasText', 'contains', 'count', 'hidden', 'visible', 'enabled', 'checked'];
const ROLES = ['button', 'link', 'textbox', 'checkbox', 'radio', 'combobox', 'heading', 'tab', 'menuitem', 'dialog', 'row', 'cell', 'listitem', 'status', 'alert', 'navigation', 'region', 'searchbox', 'switch', 'option', 'img'];
const TOP_KEYS = ['title', 'description', 'tags', 'priority', 'start', 'viewport', 'vars', 'steps'];

function dslComplete(ctx: CompletionContext): CompletionResult | null {
  const line = ctx.state.doc.lineAt(ctx.pos);
  const before = line.text.slice(0, ctx.pos - line.from);
  const stepStart = before.match(/^\s*-\s+(\w*)$/);
  if (stepStart) {
    return {
      from: ctx.pos - stepStart[1].length,
      options: STEP_COMPLETIONS.map((c) => ({ label: c.label, detail: tr(c.detailKey), apply: c.apply, type: 'keyword' })),
    };
  }
  const role = before.match(/role:\s*(\w*)$/);
  if (role) return { from: ctx.pos - role[1].length, options: ROLES.map((r) => ({ label: r, type: 'enum' })) };
  const inBrace = before.match(/[{,]\s*(\w*)$/);
  if (inBrace) return { from: ctx.pos - inBrace[1].length, options: LOCATOR_KEYS.map((k) => ({ label: k, type: 'property', apply: `${k}: ` })) };
  const top = before.match(/^(\w*)$/);
  if (top && ctx.explicit) return { from: line.from, options: TOP_KEYS.map((k) => ({ label: k, type: 'property', apply: `${k}: ` })) };
  return null;
}

export interface YamlEditorHandle {
  view: EditorView | null;
}

export function YamlEditor({
  value, onChange, diagnostics, markers, lineClasses, onSave, onRun, onInlineEdit, focusLine, handleRef, readOnly,
}: {
  value: string; onChange: (v: string) => void; diagnostics: LineDiag[]; markers: LineMarker[]; lineClasses: { line: number; cls: string }[];
  onSave?: () => void; onRun?: () => void; onInlineEdit?: () => void; focusLine?: { line: number; nonce: number } | null;
  handleRef?: React.MutableRefObject<YamlEditorHandle>; readOnly?: boolean;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const cb = useRef({ onChange, onSave, onRun, onInlineEdit });
  cb.current = { onChange, onSave, onRun, onInlineEdit };

  useEffect(() => {
    const ext: Extension[] = [
      lineNumbers(),
      gutter({ class: 'cm-step-gutter', markers: (v) => v.state.field(markerField) }),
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
      markerField,
      lineClassField,
      autocompletion({ override: [dslComplete], icons: false }),
      cmPlaceholder('title: …\nsteps:\n  - open: /'),
      EditorState.tabSize.of(2),
      EditorState.readOnly.of(!!readOnly),
      keymap.of([
        { key: 'Mod-s', run: () => (cb.current.onSave?.(), true) },
        { key: 'Mod-Enter', run: () => (cb.current.onRun?.(), true) },
        { key: 'Mod-k', run: () => (cb.current.onInlineEdit?.(), true) },
        indentWithTab,
        ...defaultKeymap,
        ...historyKeymap,
        ...searchKeymap,
      ]),
      EditorView.updateListener.of((u) => {
        if (u.docChanged) cb.current.onChange(u.state.doc.toString());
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

  // 外部からの変更（AI の適用・ファイル監視）をエディタへ反映する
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
