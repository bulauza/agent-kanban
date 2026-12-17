// 画面の比較（src/visual-compare.js）で、開発サーバーのページを撮る。Electron のメインプロセスだけで使う
// - 画面に出さないウィンドウ（offscreen）で開き、ページの高さまで広げて撮る（長すぎるページは MAX_HEIGHT で切る）
// - 撮るたびに別のセッション（保存しない）を使う。内蔵ブラウザのログインや Cookie を書き換えない
// - Node もプリロードも使わせない。http(s) 以外へは移らせない。ポップアップは開かない
// - ログインのページを指定したときは、先にそのページで、アカウントとパスワードを入れて送る
const crypto = require('crypto');

const WIDTH = 1280;
const HEIGHT = 800;
const MAX_HEIGHT = 6000;
const LOAD_TIMEOUT_MS = 30000;
const SETTLE_MS = 800; // 読み込んだあと、描画が落ち着くまで待つ

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ログインのフォームに入れて送る（ページの JS とは別の世界で動かす）
function loginScript(username, password) {
  return `(() => {
  const shown = (el) => !!el && !el.disabled && (el.offsetWidth > 0 || el.offsetHeight > 0 || el.getClientRects().length > 0);
  const pw = Array.from(document.querySelectorAll('input[type="password"]')).find(shown);
  if (!pw) return 'no-password-field';
  const scope = pw.form || document;
  const inputs = Array.from(scope.querySelectorAll('input')).filter((i) => ['text', 'email', 'tel', ''].includes((i.getAttribute('type') || '').toLowerCase()) && shown(i));
  const user = inputs.find((i) => /username|email/i.test(i.autocomplete || '')) || inputs.filter((i) => i.compareDocumentPosition(pw) & Node.DOCUMENT_POSITION_FOLLOWING).pop();
  const set = (el, v) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  if (user) set(user, ${JSON.stringify(String(username || ''))});
  set(pw, ${JSON.stringify(String(password || ''))});
  const f = pw.form;
  const btn = (f || document).querySelector('button[type="submit"], input[type="submit"], button:not([type])');
  if (btn) btn.click();
  else if (f && f.requestSubmit) f.requestSubmit();
  else pw.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  return 'ok';
})()`;
}

function load(wc, url) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (err) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      wc.removeListener('did-finish-load', ok);
      wc.removeListener('did-fail-load', fail);
      resolve(err || '');
    };
    const ok = () => finish('');
    // メインフレームの読み込みの失敗だけを見る（-3 は別のページへ移ったときの中断）
    const fail = (_e, code, desc, _url, isMain) => {
      if (isMain && code !== -3) finish(`${desc || code}`);
    };
    const timer = setTimeout(() => finish(''), LOAD_TIMEOUT_MS); // 読み込みが終わらなくても、見えているところを撮る
    wc.on('did-finish-load', ok);
    wc.on('did-fail-load', fail);
    wc.loadURL(url).catch(() => {});
  });
}

// ログインを送ったあと、ページが移るか、少し待つ
function waitNavigation(wc, ms = 8000) {
  return new Promise((resolve) => {
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      wc.removeListener('did-finish-load', done);
      resolve();
    }
    wc.once('did-finish-load', done);
  });
}

/**
 * @param {{ BrowserWindow: any, origin: string, pages: string[], login?: { path: string, username: string, password: string }|null, width?: number }} p
 * @returns {Promise<Array<{ path: string, png?: Buffer, error?: string }>>}
 */
async function capturePages({ BrowserWindow, origin, pages, login = null, width = WIDTH }) {
  const partition = `visual-compare-${crypto.randomBytes(6).toString('hex')}`; // persist: を付けないので、保存しない
  const win = new BrowserWindow({
    show: false,
    width,
    height: HEIGHT,
    useContentSize: true,
    paintWhenInitiallyHidden: true,
    webPreferences: { partition, offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, backgroundThrottling: false },
  });
  const wc = win.webContents;
  wc.setAudioMuted(true);
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  const httpOnly = (e, url) => {
    if (!/^https?:\/\//i.test(String(url))) e.preventDefault();
  };
  wc.on('will-navigate', httpOnly);
  wc.on('will-redirect', httpOnly);
  wc.session.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  const out = [];
  try {
    if (login && login.path && login.password) {
      const err = await load(wc, origin + login.path);
      if (!err) {
        await sleep(SETTLE_MS);
        const r = await wc.executeJavaScriptInIsolatedWorld(1730, [{ code: loginScript(login.username, login.password) }]).catch(() => '');
        if (r === 'ok') await waitNavigation(wc);
      }
    }
    for (const p of pages) {
      try {
        win.setContentSize(width, HEIGHT);
        const err = await load(wc, origin + p);
        if (err) {
          out.push({ path: p, error: err });
          continue;
        }
        await sleep(SETTLE_MS);
        const h = Number(await wc.executeJavaScript('Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0)').catch(() => HEIGHT)) || HEIGHT;
        const height = Math.min(MAX_HEIGHT, Math.max(HEIGHT, Math.ceil(h)));
        if (height !== HEIGHT) {
          win.setContentSize(width, height);
          await sleep(400);
        }
        const img = await wc.capturePage({ x: 0, y: 0, width, height });
        // 画面の倍率（Retina）に関わらず、同じ大きさで比べられるように揃える
        const size = img.getSize();
        const png = size.width !== width ? img.resize({ width, height, quality: 'best' }).toPNG() : img.toPNG();
        out.push({ path: p, png });
      } catch (err) {
        out.push({ path: p, error: (err && err.message) || String(err) });
      }
    }
  } finally {
    if (!win.isDestroyed()) win.destroy();
  }
  return out;
}

module.exports = { capturePages, loginScript };
