// Pocket Shop のクライアント。状態は localStorage に保存する。
const $app = document.getElementById('app');
const state = {
  products: [],
  cart: JSON.parse(localStorage.getItem('cart') || '{}'),
  user: JSON.parse(localStorage.getItem('user') || 'null'),
  coupon: null,
  bug: false,
};
const yen = (n) => `¥${n.toLocaleString('ja-JP')}`;
const save = () => {
  localStorage.setItem('cart', JSON.stringify(state.cart));
  localStorage.setItem('user', JSON.stringify(state.user));
  renderHeader();
};
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove('show'), 4000);
}

function renderHeader() {
  const count = Object.values(state.cart).reduce((a, b) => a + b, 0);
  document.getElementById('cart-count').textContent = String(count);
  document.getElementById('user-area').innerHTML = state.user
    ? `<span class="who">${esc(state.user.name)}</span> <button type="button" id="logout" class="link">ログアウト</button>`
    : `<a href="/login" data-link>ログイン</a>`;
  document.getElementById('logout')?.addEventListener('click', () => {
    state.user = null;
    save();
    toast('ログアウトしました');
    navigate('/');
  });
}

function navigate(path) {
  history.pushState({}, '', path);
  route();
}

document.addEventListener('click', (e) => {
  const a = e.target.closest('a[data-link]');
  if (a) {
    e.preventDefault();
    navigate(a.getAttribute('href'));
  }
});
window.addEventListener('popstate', route);

const views = {
  '/': viewProducts,
  '/login': viewLogin,
  '/cart': viewCart,
  '/checkout': viewCheckout,
  '/complete': viewComplete,
  '/settings': viewSettings,
};

function route() {
  const m = location.pathname.match(/^\/products\/(\w+)$/);
  if (m) return viewProduct(m[1]);
  (views[location.pathname] ?? viewNotFound)();
  $app.focus();
}

function viewProducts() {
  document.title = '商品一覧 | Pocket Shop';
  const q = new URLSearchParams(location.search).get('q') ?? '';
  const cat = new URLSearchParams(location.search).get('category') ?? 'all';
  const list = state.products.filter((p) => p.name.includes(q) && (cat === 'all' || p.category === cat));
  $app.innerHTML = `
    <h1>商品一覧</h1>
    <form id="search" role="search" class="row">
      <label>キーワード <input type="search" name="q" value="${esc(q)}" placeholder="商品名で検索" /></label>
      <label>カテゴリ
        <select name="category">
          <option value="all" ${cat === 'all' ? 'selected' : ''}>すべて</option>
          <option value="drink" ${cat === 'drink' ? 'selected' : ''}>ドリンク</option>
          <option value="food" ${cat === 'food' ? 'selected' : ''}>フード</option>
          <option value="goods" ${cat === 'goods' ? 'selected' : ''}>グッズ</option>
        </select>
      </label>
      <button type="submit">検索</button>
    </form>
    <p class="muted" aria-live="polite">${list.length} 件の商品</p>
    <ul class="grid" aria-label="商品">
      ${list
        .map(
          (p) => `<li class="card" aria-label="${esc(p.name)}">
            <a href="/products/${p.id}" data-link><h2>${esc(p.name)}</h2></a>
            <p class="price">${yen(p.price)}</p>
            <button type="button" data-add="${p.id}" aria-label="${esc(p.name)}をカートに追加">カートに追加</button>
          </li>`,
        )
        .join('')}
    </ul>
    ${list.length === 0 ? '<p>該当する商品はありません</p>' : ''}`;
  $app.querySelector('#search').addEventListener('submit', (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const params = new URLSearchParams();
    if (fd.get('q')) params.set('q', fd.get('q'));
    if (fd.get('category') !== 'all') params.set('category', fd.get('category'));
    navigate(`/${params.toString() ? '?' + params : ''}`);
  });
  $app.querySelectorAll('[data-add]').forEach((b) =>
    b.addEventListener('click', () => {
      const id = b.dataset.add;
      state.cart[id] = (state.cart[id] ?? 0) + 1;
      save();
      toast(`${state.products.find((p) => p.id === id).name}をカートに追加しました`);
    }),
  );
}

function viewProduct(id) {
  const p = state.products.find((x) => x.id === id);
  if (!p) return viewNotFound();
  document.title = `${p.name} | Pocket Shop`;
  $app.innerHTML = `
    <nav aria-label="パンくず"><a href="/" data-link>商品一覧</a> › ${esc(p.name)}</nav>
    <h1>${esc(p.name)}</h1>
    <p class="price">${yen(p.price)}</p>
    <label>数量 <input type="number" id="qty" min="1" max="9" value="1" /></label>
    <button type="button" id="add">カートに入れる</button>`;
  $app.querySelector('#add').addEventListener('click', () => {
    const n = Math.max(1, Math.min(9, Number($app.querySelector('#qty').value) || 1));
    state.cart[id] = (state.cart[id] ?? 0) + n;
    save();
    toast(`${p.name}を${n}個カートに追加しました`);
  });
}

function viewLogin() {
  document.title = 'ログイン | Pocket Shop';
  $app.innerHTML = `
    <h1>ログイン</h1>
    <form id="login" class="stack" novalidate>
      <label>メールアドレス <input type="email" name="email" autocomplete="username" required /></label>
      <label>パスワード <input type="password" name="password" autocomplete="current-password" required /></label>
      <p id="login-error" role="alert" class="error"></p>
      <button type="submit">ログインする</button>
    </form>
    <p class="muted">デモアカウント: demo@example.com / demo1234</p>`;
  $app.querySelector('#login').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const err = $app.querySelector('#login-error');
    if (!fd.get('email') || !fd.get('password')) {
      err.textContent = 'メールアドレスとパスワードを入力してください';
      return;
    }
    const res = await fetch('/api/login', { method: 'POST', body: JSON.stringify(Object.fromEntries(fd)) });
    const body = await res.json();
    if (!res.ok) {
      err.textContent = body.error;
      return;
    }
    state.user = body;
    save();
    toast(`ようこそ、${body.name}さん`);
    navigate(new URLSearchParams(location.search).get('next') ?? '/');
  });
}

function totals() {
  const lines = Object.entries(state.cart)
    .filter(([, n]) => n > 0)
    .map(([id, n]) => ({ p: state.products.find((x) => x.id === id), n }))
    .filter((l) => l.p);
  const subtotal = lines.reduce((a, l) => a + l.p.price * l.n, 0);
  const discount = state.coupon === 'SAVE10' ? Math.floor(subtotal * 0.1) : 0;
  // DEMO_BUG=1 のときは値引きを二重に引く（不具合のデモ）
  const total = subtotal - discount - (state.bug ? discount : 0);
  return { lines, subtotal, discount, total };
}

function viewCart() {
  document.title = 'カート | Pocket Shop';
  const { lines, subtotal, discount, total } = totals();
  if (lines.length === 0) {
    $app.innerHTML = `<h1>カート</h1><p>カートは空です</p><a href="/" data-link>商品を見る</a>`;
    return;
  }
  $app.innerHTML = `
    <h1>カート</h1>
    <table aria-label="カートの中身">
      <thead><tr><th>商品</th><th>数量</th><th>小計</th><th></th></tr></thead>
      <tbody>
        ${lines
          .map(
            (l) => `<tr aria-label="${esc(l.p.name)}">
              <td>${esc(l.p.name)}</td>
              <td><button type="button" data-dec="${l.p.id}" aria-label="${esc(l.p.name)}を1つ減らす">−</button>
                  <span data-testid="qty-${l.p.id}">${l.n}</span>
                  <button type="button" data-inc="${l.p.id}" aria-label="${esc(l.p.name)}を1つ増やす">＋</button></td>
              <td>${yen(l.p.price * l.n)}</td>
              <td><button type="button" data-del="${l.p.id}">削除</button></td>
            </tr>`,
          )
          .join('')}
      </tbody>
    </table>
    <form id="coupon" class="row">
      <label>クーポンコード <input name="code" value="${esc(state.coupon ?? '')}" /></label>
      <button type="submit">適用</button>
    </form>
    <dl class="summary">
      <dt>小計</dt><dd data-testid="subtotal">${yen(subtotal)}</dd>
      ${discount ? `<dt>割引</dt><dd data-testid="discount">−${yen(discount)}</dd>` : ''}
      <dt>合計</dt><dd data-testid="total">${yen(total)}</dd>
    </dl>
    <button type="button" id="to-checkout" class="primary">レジに進む</button>`;
  const bump = (id, d) => {
    state.cart[id] = Math.max(0, (state.cart[id] ?? 0) + d);
    if (state.cart[id] === 0) delete state.cart[id];
    save();
    viewCart();
  };
  $app.querySelectorAll('[data-inc]').forEach((b) => b.addEventListener('click', () => bump(b.dataset.inc, 1)));
  $app.querySelectorAll('[data-dec]').forEach((b) => b.addEventListener('click', () => bump(b.dataset.dec, -1)));
  $app.querySelectorAll('[data-del]').forEach((b) =>
    b.addEventListener('click', () => {
      delete state.cart[b.dataset.del];
      save();
      toast('商品を削除しました');
      viewCart();
    }),
  );
  $app.querySelector('#coupon').addEventListener('submit', (e) => {
    e.preventDefault();
    const code = new FormData(e.target).get('code').trim().toUpperCase();
    if (code === 'SAVE10') {
      state.coupon = code;
      toast('クーポンを適用しました（10% OFF）');
    } else {
      state.coupon = null;
      toast('このクーポンは使えません');
    }
    viewCart();
  });
  $app.querySelector('#to-checkout').addEventListener('click', () => navigate(state.user ? '/checkout' : '/login?next=/checkout'));
}

function viewCheckout() {
  document.title = 'お届け先の入力 | Pocket Shop';
  if (!state.user) return navigate('/login?next=/checkout');
  const { total } = totals();
  $app.innerHTML = `
    <h1>お届け先の入力</h1>
    <form id="checkout" class="stack" novalidate>
      <label>お名前 <input name="name" required /></label>
      <label>郵便番号 <input name="zip" placeholder="123-4567" required /></label>
      <label>住所 <input name="address" required /></label>
      <fieldset><legend>お支払い方法</legend>
        <label><input type="radio" name="pay" value="card" checked /> クレジットカード</label>
        <label><input type="radio" name="pay" value="cod" /> 代金引換</label>
      </fieldset>
      <label><input type="checkbox" name="agree" /> 利用規約に同意する</label>
      <p id="checkout-error" role="alert" class="error"></p>
      <p>お支払い金額: <strong data-testid="checkout-total">${yen(total)}</strong></p>
      <button type="submit" class="primary">注文を確定する</button>
    </form>`;
  $app.querySelector('#checkout').addEventListener('submit', (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const err = $app.querySelector('#checkout-error');
    if (!fd.get('name') || !fd.get('address')) return (err.textContent = 'お名前と住所を入力してください');
    if (!/^\d{3}-\d{4}$/.test(fd.get('zip'))) return (err.textContent = '郵便番号は 123-4567 の形式で入力してください');
    if (!fd.get('agree')) return (err.textContent = '利用規約への同意が必要です');
    const orderNo = 'A' + String(Date.now()).slice(-6);
    sessionStorage.setItem('lastOrder', JSON.stringify({ orderNo, total, name: fd.get('name') }));
    state.cart = {};
    state.coupon = null;
    save();
    navigate('/complete');
  });
}

function viewComplete() {
  document.title = 'ご注文完了 | Pocket Shop';
  const o = JSON.parse(sessionStorage.getItem('lastOrder') || 'null');
  $app.innerHTML = o
    ? `<h1>ご注文ありがとうございました</h1><p>注文番号: <strong data-testid="order-no">${o.orderNo}</strong></p><p>${esc(o.name)} 様、お支払い金額 ${yen(o.total)}</p><a href="/" data-link>買い物を続ける</a>`
    : `<h1>注文情報がありません</h1><a href="/" data-link>商品一覧へ</a>`;
}

function viewSettings() {
  document.title = '設定 | Pocket Shop';
  if (!state.user) return navigate('/login?next=/settings');
  $app.innerHTML = `
    <h1>設定</h1>
    <form id="profile" class="stack">
      <label>表示名 <input name="name" value="${esc(state.user.name)}" /></label>
      <label><input type="checkbox" name="news" ${state.user.news ? 'checked' : ''} /> お知らせメールを受け取る</label>
      <button type="submit">保存</button>
    </form>`;
  $app.querySelector('#profile').addEventListener('submit', (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const name = String(fd.get('name')).trim();
    if (!name) return toast('表示名を入力してください');
    state.user = { ...state.user, name, news: !!fd.get('news') };
    save();
    toast('設定を保存しました');
  });
}

function viewNotFound() {
  document.title = 'ページが見つかりません | Pocket Shop';
  $app.innerHTML = `<h1>ページが見つかりません</h1><a href="/" data-link>トップへ</a>`;
}

(async () => {
  const [products, config] = await Promise.all([fetch('/api/products').then((r) => r.json()), fetch('/api/config').then((r) => r.json())]);
  state.products = products;
  state.bug = config.bug;
  renderHeader();
  route();
})();
