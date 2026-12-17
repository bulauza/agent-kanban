// エージェントの動作確認（src/agent-verify.js）で使うブラウザ。Electron のメインプロセスだけで使う
// - 内蔵ブラウザと同じ Chromium を、画面に出さないウィンドウ（offscreen）で開く
// - 動作確認ごとに別のセッション（保存しない）を使う。内蔵ブラウザのログインや Cookie を書き換えない
// - Node もプリロードも使わせない。http(s) 以外へは移らせない。ポップアップは開かない（同じウィンドウで開く）
// - クリック・入力は、本物のマウス・キーボードの入力（sendInputEvent）として送る
const crypto = require('crypto');

const WIDTH = 1280;
const HEIGHT = 800;
const FRAME_WIDTH = 800; // 録画のコマの幅（GIF を小さくする）
const LOAD_TIMEOUT_MS = 30000;
const SETTLE_MS = 600; // 操作のあと、描画が落ち着くまで待つ
const WORLD_ID = 1731; // ページの JS とは別の世界で調べる（ページのスクリプトに邪魔されない）

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ページの中で動かす、部品を探す処理（文字列にして渡す）
// 探し方: ref（browser_snapshot で付けた番号）・CSS セレクタ・見えている文字（ボタン・リンク・ラベル・placeholder など）
const FIND_FN = `function __wtkFind(q, forInput) {
  const shown = (el) => { if (!el || !el.getClientRects().length) return false; const s = getComputedStyle(el); return s.visibility !== 'hidden' && s.display !== 'none'; };
  const norm = (s) => String(s || '').replace(/\\s+/g, ' ').trim().toLowerCase();
  if (q.ref) return document.querySelector('[data-wtk-ref="' + String(q.ref).replace(/[^0-9]/g, '') + '"]');
  if (q.selector) { let el = null; try { el = Array.from(document.querySelectorAll(q.selector)).find(shown) || document.querySelector(q.selector); } catch (e) { throw new Error('bad selector: ' + q.selector); } return el; }
  const want = norm(q.text);
  if (!want) return null;
  const inputs = 'input:not([type=hidden]), textarea, select, [contenteditable=""], [contenteditable="true"]';
  const clickable = 'button, a, [role=button], [role=link], [role=tab], [role=menuitem], [role=checkbox], [role=option], summary, label, input[type=button], input[type=submit], input[type=checkbox], input[type=radio], [onclick], [tabindex]';
  const names = (el) => {
    const out = [el.getAttribute('aria-label'), el.getAttribute('title'), el.getAttribute('placeholder'), el.getAttribute('name'), el.getAttribute('alt')];
    if (el.tagName === 'INPUT' && /^(button|submit|reset)$/i.test(el.type)) out.push(el.value);
    if (!forInput) out.push(el.innerText || el.textContent);
    if (el.id) { const l = document.querySelector('label[for="' + CSS.escape(el.id) + '"]'); if (l) out.push(l.innerText); }
    const wrap = el.closest('label'); if (wrap && forInput) out.push(wrap.innerText);
    return out.map(norm).filter(Boolean);
  };
  const pool = Array.from(document.querySelectorAll(forInput ? inputs : clickable)).filter(shown);
  return pool.find((el) => names(el).includes(want)) || pool.find((el) => names(el).some((n) => n.includes(want)))
    || (forInput ? null : Array.from(document.querySelectorAll('body *')).filter(shown).reverse().find((el) => norm(el.innerText) === want) || null);
}`;

// 部品を画面の真ん中あたりへ出して、その中心の位置（ウィンドウの中の CSS ピクセル）を返す
function locateScript(q, forInput) {
  return `(() => {
  ${FIND_FN}
  const el = __wtkFind(${JSON.stringify(q)}, ${forInput ? 'true' : 'false'});
  if (!el) return { error: 'not-found' };
  el.scrollIntoView({ block: 'center', inline: 'center' });
  const r = el.getBoundingClientRect();
  const tag = el.tagName.toLowerCase();
  const secret = tag === 'input' && String(el.type).toLowerCase() === 'password';
  const label = (el.getAttribute('aria-label') || el.innerText || (secret ? '' : el.value) || el.getAttribute('placeholder') || '').replace(/\\s+/g, ' ').trim().slice(0, 60);
  return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + Math.min(r.height / 2, 20)), tag, label, secret, editable: el.matches('input, textarea, select, [contenteditable]') };
})()`;
}

// 入力欄の中身を選んでおく（このあと insertText で置き換える）
function selectAllScript(q) {
  return `(() => {
  ${FIND_FN}
  const el = __wtkFind(${JSON.stringify(q)}, true);
  if (!el) return false;
  el.focus();
  if (typeof el.select === 'function') el.select();
  else { const r = document.createRange(); r.selectNodeContents(el); const s = getSelection(); s.removeAllRanges(); s.addRange(r); }
  return true;
})()`;
}

// エージェントに渡すページのまとめ（見えている文字と、操作できる部品の一覧。部品には ref を付ける）
const SNAPSHOT_SCRIPT = `(() => {
  const shown = (el) => { if (!el.getClientRects().length) return false; const s = getComputedStyle(el); return s.visibility !== 'hidden' && s.display !== 'none'; };
  const sel = 'a[href], button, input:not([type=hidden]), textarea, select, [role=button], [role=link], [role=tab], [role=checkbox], [role=menuitem], [contenteditable=""], [contenteditable="true"], summary';
  document.querySelectorAll('[data-wtk-ref]').forEach((el) => el.removeAttribute('data-wtk-ref'));
  const items = [];
  let n = 0;
  for (const el of document.querySelectorAll(sel)) {
    if (!shown(el)) continue;
    if (++n > 80) break;
    el.setAttribute('data-wtk-ref', String(n));
    const tag = el.tagName.toLowerCase();
    const type = el.getAttribute('type') || el.getAttribute('role') || '';
    const text = (el.getAttribute('aria-label') || el.innerText || el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('name') || '').replace(/\\s+/g, ' ').trim().slice(0, 80);
    const value = tag === 'input' || tag === 'textarea' || tag === 'select' ? (type === 'password' ? '' : String(el.value || '').slice(0, 60)) : '';
    const state = [el.disabled ? 'disabled' : '', el.checked ? 'checked' : ''].filter(Boolean).join(',');
    items.push({ ref: n, tag, type, text, value, state });
  }
  const text = (document.body ? document.body.innerText : '').replace(/\\n{3,}/g, '\\n\\n').slice(0, 4000);
  return { title: document.title, url: location.href, text, items };
})()`;

// キーの名前 → sendInputEvent の keyCode と、文字として送るもの
function keyEvents(key) {
  const k = String(key || '').trim();
  const map = { enter: ['Enter', '\r'], return: ['Enter', '\r'], tab: ['Tab', '\t'], escape: ['Escape', ''], esc: ['Escape', ''], backspace: ['Backspace', ''], delete: ['Delete', ''], space: ['Space', ' '], arrowup: ['Up', ''], arrowdown: ['Down', ''], arrowleft: ['Left', ''], arrowright: ['Right', ''], up: ['Up', ''], down: ['Down', ''], left: ['Left', ''], right: ['Right', ''], home: ['Home', ''], end: ['End', ''], pageup: ['PageUp', ''], pagedown: ['PageDown', ''] };
  const hit = map[k.toLowerCase()];
  if (hit) return { keyCode: hit[0], char: hit[1] };
  if ([...k].length === 1) return { keyCode: k, char: k };
  return null;
}

/**
 * @param {{ BrowserWindow: any, width?: number, height?: number, isAllowedUrl?: (url: string) => boolean }} p
 *   isAllowedUrl: 移ってよい URL（タスクの開発サーバーだけにする）。省くと http(s) ならよい
 */
function createVerifyBrowser({ BrowserWindow, width = WIDTH, height = HEIGHT, isAllowedUrl = null }) {
  const partition = `agent-verify-${crypto.randomBytes(6).toString('hex')}`; // persist: を付けないので、保存しない
  const win = new BrowserWindow({
    show: false,
    width,
    height,
    useContentSize: true,
    paintWhenInitiallyHidden: true,
    webPreferences: { partition, offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, backgroundThrottling: false },
  });
  const wc = win.webContents;
  wc.setAudioMuted(true);
  const allowed = (url) => /^https?:\/\//i.test(String(url)) && (!isAllowedUrl || isAllowedUrl(String(url)));
  // 新しいウィンドウで開くリンクは、同じウィンドウで開く（録画に残るように）
  wc.setWindowOpenHandler(({ url }) => {
    if (allowed(url)) wc.loadURL(url).catch(() => {});
    return { action: 'deny' };
  });
  const guard = (e, url) => {
    if (!allowed(url)) e.preventDefault();
  };
  wc.on('will-navigate', guard);
  wc.on('will-redirect', guard);
  wc.session.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  // ページのエラー（console.error・読み込みの失敗）を貯めて、エージェントに知らせる
  let errors = [];
  const pushError = (s) => {
    errors.push(String(s).slice(0, 500));
    if (errors.length > 30) errors = errors.slice(-30);
  };
  // Electron 35 からは、イベントの中に level（'error' など）と message が入る
  wc.on('console-message', (e) => {
    if (e && e.level === 'error') pushError(e.message);
  });
  wc.on('did-fail-load', (_e, code, desc, url, isMain) => {
    if (isMain && code !== -3) pushError(`load failed: ${desc || code} ${url || ''}`);
  });
  wc.on('render-process-gone', (_e, d) => pushError(`page crashed: ${(d && d.reason) || ''}`));

  const run = (code) => wc.executeJavaScriptInIsolatedWorld(WORLD_ID, [{ code }]);

  function load(url) {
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
      const fail = (_e, code, desc, _url, isMain) => {
        if (isMain && code !== -3) finish(`${desc || code}`);
      };
      const timer = setTimeout(() => finish(''), LOAD_TIMEOUT_MS);
      wc.on('did-finish-load', ok);
      wc.on('did-fail-load', fail);
      wc.loadURL(url).catch(() => {});
    });
  }

  async function mouseClick(x, y) {
    wc.sendInputEvent({ type: 'mouseMove', x, y });
    wc.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
    wc.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
  }

  async function sendKey(key) {
    const ev = keyEvents(key);
    if (!ev) throw new Error(`unknown key: ${key}`);
    wc.sendInputEvent({ type: 'keyDown', keyCode: ev.keyCode });
    if (ev.char) wc.sendInputEvent({ type: 'char', keyCode: ev.char });
    wc.sendInputEvent({ type: 'keyUp', keyCode: ev.keyCode });
  }

  return {
    width,
    height,
    async goto(url) {
      if (!allowed(url)) throw new Error(`not allowed: ${url}`);
      const err = await load(url);
      await sleep(SETTLE_MS);
      return err;
    },
    // 部品の位置を調べる（クリックの前に、録画に印を付けるため）
    async locate(q, { forInput = false } = {}) {
      const r = await run(locateScript(q, forInput));
      if (!r || r.error) return null;
      await sleep(120); // scrollIntoView の描画を待つ
      return r;
    },
    async click(at) {
      wc.focus();
      await mouseClick(at.x, at.y);
      await sleep(SETTLE_MS);
    },
    async type(q, at, text, { submit = false } = {}) {
      wc.focus();
      await mouseClick(at.x, at.y);
      await sleep(80);
      await run(selectAllScript(q));
      wc.insertText(String(text));
      if (submit) {
        await sleep(80);
        await sendKey('Enter');
      }
      await sleep(SETTLE_MS);
    },
    async press(key) {
      wc.focus();
      await sendKey(key);
      await sleep(SETTLE_MS);
    },
    async scroll(dy) {
      wc.sendInputEvent({ type: 'mouseWheel', x: Math.round(width / 2), y: Math.round(height / 2), deltaX: 0, deltaY: -dy });
      await sleep(SETTLE_MS);
    },
    async waitForText(text, timeoutMs = 10000) {
      const want = String(text || '').replace(/\s+/g, ' ').trim();
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const has = await run(`(() => (document.body ? document.body.innerText : '').replace(/\\s+/g, ' ').includes(${JSON.stringify(want)}))()`).catch(() => false);
        if (has) return true;
        await sleep(250);
      }
      return false;
    },
    snapshot() {
      return run(SNAPSHOT_SCRIPT);
    },
    url() {
      return wc.getURL();
    },
    // 新しく出たページのエラー（読んだら空にする）
    takeErrors() {
      const out = errors;
      errors = [];
      return out;
    },
    // 録画のコマ（幅 FRAME_WIDTH に縮めた BGRA）
    async frame() {
      const img = await wc.capturePage({ x: 0, y: 0, width, height });
      const fw = Math.min(FRAME_WIDTH, width);
      const fh = Math.round((height * fw) / width);
      const small = img.resize({ width: fw, height: fh, quality: 'good' });
      const size = small.getSize();
      return { width: size.width, height: size.height, data: small.toBitmap(), scale: size.width / width };
    },
    // エージェントに見せるスクリーンショット（PNG。大きすぎないように幅 1280 まで）
    async png() {
      const img = await wc.capturePage({ x: 0, y: 0, width, height });
      const size = img.getSize();
      return size.width > width ? img.resize({ width, height, quality: 'good' }).toPNG() : img.toPNG();
    },
    destroy() {
      if (!win.isDestroyed()) win.destroy();
    },
  };
}

module.exports = { createVerifyBrowser, keyEvents, locateScript, SNAPSHOT_SCRIPT, FRAME_WIDTH };
