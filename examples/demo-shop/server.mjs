// Pocket Shop — CC E2E Studio のデモ用 SPA（依存なし）。
// PORT 環境変数のポートで待ち受け、未知のパスは index.html を返す（History API ルーティング）。
// DEMO_BUG=1 で「クーポン適用後の合計が誤る」不具合を仕込む（トリアージのデモ用）。
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(fileURLToPath(new URL('.', import.meta.url)), 'public');
const port = Number(process.env.PORT || 5179);
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };

const PRODUCTS = [
  { id: 'p1', name: 'カフェラテ', price: 480, category: 'drink' },
  { id: 'p2', name: '抹茶ラテ', price: 520, category: 'drink' },
  { id: 'p3', name: 'クロワッサン', price: 320, category: 'food' },
  { id: 'p4', name: 'チーズケーキ', price: 560, category: 'food' },
  { id: 'p5', name: 'コーヒー豆 200g', price: 1680, category: 'goods' },
];

createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (url.pathname === '/api/products') {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify(PRODUCTS));
  }
  if (url.pathname === '/api/config') {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ bug: process.env.DEMO_BUG === '1' }));
  }
  if (url.pathname === '/api/login' && req.method === 'POST') {
    let body = '';
    for await (const c of req) body += c;
    const { email, password } = JSON.parse(body || '{}');
    const ok = email === 'demo@example.com' && password === 'demo1234';
    res.writeHead(ok ? 200 : 401, { 'content-type': 'application/json' });
    return res.end(JSON.stringify(ok ? { name: 'デモ ユーザー', email } : { error: 'メールアドレスまたはパスワードが違います' }));
  }
  const rel = normalize(url.pathname).replace(/^(\.\.[/\\])+/, '');
  const file = join(root, rel);
  try {
    if (!file.startsWith(root) || !extname(file)) throw new Error('spa');
    const data = await readFile(file);
    res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' });
    res.end(data);
  } catch {
    res.writeHead(200, { 'content-type': types['.html'] });
    res.end(await readFile(join(root, 'index.html')));
  }
}).listen(port, '127.0.0.1', () => console.log(`Pocket Shop: http://localhost:${port}`));
