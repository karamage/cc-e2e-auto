// YAML フローテキストのステップ単位操作（並べ替え・複製・削除・挿入・Quick Fix）。
// parse_flow が返す 1 始まりの行番号を使って安全にスライスする。
import type { Step } from './types';

function stepRanges(text: string, steps: Step[]): { start: number; end: number }[] {
  const lines = text.split('\n');
  const starts = steps.map((s) => (s.line ? s.line - 1 : -1));
  return starts.map((st, i) => {
    if (st < 0 || st >= lines.length) return { start: -1, end: -1 };
    let end = lines.length;
    if (i + 1 < starts.length && starts[i + 1] > st) {
      end = starts[i + 1];
    } else {
      // 最終ステップ: 次のトップレベルキー（インデント 0 の非空・非コメント行）まで
      const indent = lines[st].length - lines[st].trimStart().length;
      for (let j = st + 1; j < lines.length; j++) {
        const raw = lines[j];
        const trimmed = raw.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const curIndent = raw.length - raw.trimStart().length;
        if (curIndent < indent) {
          end = j;
          break;
        }
      }
      // 末尾の空行は範囲に含めない
      while (end > st + 1 && lines[end - 1].trim() === '') end--;
    }
    return { start: st, end };
  });
}

function stepIndent(text: string, steps: Step[]): string {
  const lines = text.split('\n');
  for (const s of steps) {
    if (s.line && lines[s.line - 1]) {
      const m = lines[s.line - 1].match(/^(\s*)-/);
      if (m) return m[1];
    }
  }
  return '  ';
}

export function extractStepBlock(text: string, steps: Step[], index: number): string | null {
  const ranges = stepRanges(text, steps);
  const r = ranges[index];
  if (!r || r.start < 0) return null;
  return text.split('\n').slice(r.start, r.end).join('\n');
}

export function moveStep(text: string, steps: Step[], index: number, dir: -1 | 1): string | null {
  const target = index + dir;
  if (target < 0 || target >= steps.length) return null;
  const ranges = stepRanges(text, steps);
  const a = ranges[Math.min(index, target)];
  const b = ranges[Math.max(index, target)];
  if (!a || !b || a.start < 0 || b.start < 0 || a.end !== b.start) return null;
  const lines = text.split('\n');
  const blockA = lines.slice(a.start, a.end);
  const blockB = lines.slice(b.start, b.end);
  const next = [...lines.slice(0, a.start), ...blockB, ...blockA, ...lines.slice(b.end)];
  return next.join('\n');
}

export function duplicateStep(text: string, steps: Step[], index: number): string | null {
  const ranges = stepRanges(text, steps);
  const r = ranges[index];
  if (!r || r.start < 0) return null;
  const lines = text.split('\n');
  const block = lines.slice(r.start, r.end);
  const next = [...lines.slice(0, r.end), ...block, ...lines.slice(r.end)];
  return next.join('\n');
}

export function deleteStep(text: string, steps: Step[], index: number): string | null {
  const ranges = stepRanges(text, steps);
  const r = ranges[index];
  if (!r || r.start < 0) return null;
  const lines = text.split('\n');
  const next = [...lines.slice(0, r.start), ...lines.slice(r.end)];
  return next.join('\n');
}

export function insertStepAt(text: string, steps: Step[], afterIndex: number | null, snippet: string): { text: string; insertedLine: number } {
  const lines = text.split('\n');
  const indent = stepIndent(text, steps);
  const formatted = `${indent}- ${snippet}`;
  const ranges = stepRanges(text, steps);

  if (afterIndex === -1) {
    // 先頭に挿入
    const first = ranges[0];
    if (first && first.start >= 0) {
      const next = [...lines.slice(0, first.start), formatted, ...lines.slice(first.start)];
      return { text: next.join('\n'), insertedLine: first.start + 1 };
    }
  } else if (afterIndex !== null && ranges[afterIndex] && ranges[afterIndex].end >= 0) {
    const pos = ranges[afterIndex].end;
    const next = [...lines.slice(0, pos), formatted, ...lines.slice(pos)];
    return { text: next.join('\n'), insertedLine: pos + 1 };
  }

  // steps: の末尾に追加
  const last = ranges[ranges.length - 1];
  if (last && last.end >= 0) {
    const next = [...lines.slice(0, last.end), formatted, ...lines.slice(last.end)];
    return { text: next.join('\n'), insertedLine: last.end + 1 };
  }
  const stepsIdx = lines.findIndex((l) => /^steps:\s*$/.test(l.trim()));
  if (stepsIdx >= 0) {
    const next = [...lines.slice(0, stepsIdx + 1), formatted, ...lines.slice(stepsIdx + 1)];
    return { text: next.join('\n'), insertedLine: stepsIdx + 2 };
  }
  const suffix = text.endsWith('\n') || text === '' ? '' : '\n';
  const appended = `${text}${suffix}steps:\n${formatted}\n`;
  return { text: appended, insertedLine: appended.split('\n').length - 1 };
}

/** エディタの行番号（1始まり）から対応するステップ番号（0始まり）を見つける */
export function stepIndexForLine(text: string, steps: Step[], line: number): number | null {
  if (!steps.length) return null;
  const ranges = stepRanges(text, steps);
  const idx0 = line - 1;
  for (let i = 0; i < ranges.length; i++) {
    const r = ranges[i];
    if (r.start >= 0 && idx0 >= r.start && idx0 < r.end) return i;
  }
  return null;
}
