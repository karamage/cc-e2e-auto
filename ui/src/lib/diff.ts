// 行単位の差分（LCS）。AI の提案をエディタの内容と比べて見せるのに使う。
export type DiffLine = { kind: 'same' | 'add' | 'del'; text: string; a?: number; b?: number };

export function lineDiff(before: string, after: string): DiffLine[] {
  const a = before.replace(/\n$/, '').split('\n');
  const b = after.replace(/\n$/, '').split('\n');
  const n = a.length;
  const m = b.length;
  // 大きすぎるときは単純な置き換えとして扱う
  if (n * m > 4_000_000) {
    return [...a.map((t, i) => ({ kind: 'del' as const, text: t, a: i + 1 })), ...b.map((t, i) => ({ kind: 'add' as const, text: t, b: i + 1 }))];
  }
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ kind: 'same', text: a[i], a: i + 1, b: j + 1 });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push({ kind: 'del', text: a[i], a: i + 1 });
      i++;
    } else {
      out.push({ kind: 'add', text: b[j], b: j + 1 });
      j++;
    }
  }
  while (i < n) out.push({ kind: 'del', text: a[i], a: ++i });
  while (j < m) out.push({ kind: 'add', text: b[j], b: ++j });
  return out;
}

export function diffStats(lines: DiffLine[]) {
  return { add: lines.filter((l) => l.kind === 'add').length, del: lines.filter((l) => l.kind === 'del').length };
}
