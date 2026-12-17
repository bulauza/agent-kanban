// 詳細パネルの「画面」タブ: 変更の前（ベース）と後（このタスク）の同じページを並べ、違うところに色を付けた画像も出す
// 撮るのはメインプロセス（src/visual-compare.js）。ここでは結果を出すのと、撮り直すボタンだけ
//
// 境界: window.CompareView = {
//   init(deps)       renderer.js の部品（api・esc・icon・run）を受け取る
//   render(c, body)  タブを描く
//   update(c)        カードが変わった（状態が変わったときだけ描き直す）
//   visible(c, s)    タブを出すか（プロジェクトの設定が ON か、前に撮った結果がある）
// }
// テストからは純粋な関数（statusText・ratioText・visible）を使う
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CompareView = api;
})(typeof self !== 'undefined' ? self : this, function (root) {
  const i18n = typeof module === 'object' && module.exports ? require('./i18n.js') : root.I18n;
  function tr(key, vars) {
    if (i18n) return i18n.tr(key, vars);
    return vars ? String(key).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)) : key;
  }

  function visible(c, settings) {
    if (!c || c.kind === 'chat' || !c.worktreePath) return !!(c && c.visualCompare);
    return !!(c.visualCompare || (settings && settings.visualCompare === true));
  }

  function ratioText(ratio) {
    if (!ratio) return '0%';
    const p = ratio * 100;
    if (p < 0.01) return '<0.01%';
    return `${p < 10 ? p.toFixed(2).replace(/\.?0+$/, '') : p.toFixed(1).replace(/\.0$/, '')}%`;
  }

  function statusText(v) {
    if (!v) return tr('まだ撮っていません。タスクがレビュー待ちになると、自動で撮ります');
    if (v.state === 'queued') return tr('順番を待っています（同じプロジェクトの比較が終わるのを待っています）');
    if (v.state === 'running') {
      if (v.step === 'wait') return tr('開発サーバーが立ち上がるのを待っています…');
      if (v.step === 'capture') return tr('画面を撮っています…');
      return tr('ベースの開発サーバーを用意しています…');
    }
    if (v.state === 'failed') return tr('比べられませんでした: {reason}', { reason: v.error || '' });
    const pages = v.pages || [];
    const n = pages.filter((p) => p.changed).length;
    return n ? tr('{n} ページのうち {d} ページに違いがあります（赤いところが違います）', { n: pages.length, d: n }) : tr('{n} ページとも、見た目の違いはありません', { n: pages.length });
  }

  let d = null; // renderer.js の部品
  let shown = { id: null, sig: '' }; // 描いたカードと結果の印（同じなら描き直さない）
  const cache = new Map(); // cardId → { sig, data }（画像は大きいので、結果が変わったときだけ取り直す）

  const sigOf = (c) => {
    const v = c && c.visualCompare;
    return v ? `${v.state}:${v.step || ''}:${v.endedAt || ''}:${v.startedAt || ''}` : '';
  };

  function init(deps) {
    d = deps;
  }

  async function render(c, body) {
    shown = { id: c.id, sig: sigOf(c) };
    const v = c.visualCompare || null;
    const busy = v && (v.state === 'queued' || v.state === 'running');
    const on = d.settings().visualCompare === true;
    const head = `<div class="vc-head">
        <div class="vc-status ${v && v.state === 'failed' ? 'err' : ''}">${busy ? '<span class="spinner"></span>' : ''}${d.esc(statusText(v))}</div>
        <button class="btn small" id="vcRun" ${busy || !on ? 'disabled' : ''} title="${d.esc(on ? tr('ベースとこのタスクの開発サーバーを立ち上げて、設定したページを撮り直します') : tr('設定の「スクリプト」で、画面の比較を ON にしてください'))}">${d.icon('refresh')} ${tr('撮り直す')}</button>
      </div>
      ${on ? '' : `<p class="muted small">${tr('このプロジェクトでは画面の比較が OFF です。設定の「スクリプト」で ON にできます')}</p>`}`;
    body.innerHTML = `<div class="pad vc">${head}<div id="vcPages"></div></div>`;
    body.querySelector('#vcRun').onclick = () => d.run(() => d.api.visualCompare(c.id));
    if (!v || v.state !== 'done') return;
    const box = body.querySelector('#vcPages');
    let hit = cache.get(c.id);
    if (!hit || hit.sig !== shown.sig) {
      box.innerHTML = `<div class="muted small">${tr('画像を読み込んでいます…')}</div>`;
      let data = null;
      try {
        data = await d.api.visualCompareResult(c.id);
      } catch (err) {
        box.textContent = (err && err.message) || String(err);
        return;
      }
      hit = { sig: shown.sig, data };
      cache.set(c.id, hit);
      if (shown.id !== c.id || shown.sig !== hit.sig || !box.isConnected) return;
    }
    box.innerHTML = (hit.data.pages || []).map(pageHtml).join('');
    // 画像を押すと、その列だけを大きく出す（もう一度押すと戻す）
    box.querySelectorAll('.vc-grid img').forEach((img) => {
      img.onclick = () => img.closest('.vc-grid').classList.toggle('vc-zoom-' + img.dataset.col);
    });
  }

  function pageHtml(p) {
    const badge = p.error ? `<span class="vc-badge err">${d.esc(tr('撮れませんでした'))}</span>` : p.changed ? `<span class="vc-badge diff">${d.esc(tr('違い {ratio}', { ratio: ratioText(p.ratio) }))}</span>` : `<span class="vc-badge same">${d.esc(tr('違いなし'))}</span>`;
    const title = `<div class="vc-page-title"><code>${d.esc(p.path)}</code> ${badge}</div>`;
    if (p.error) return `<section class="vc-page">${title}<div class="muted small">${d.esc(p.error)}</div></section>`;
    const col = (key, label) => `<figure><figcaption>${d.esc(label)}</figcaption>${p[key] ? `<img src="${d.esc(p[key])}" data-col="${key}" alt="${d.esc(label)}" />` : `<div class="muted small">${tr('画像がありません')}</div>`}</figure>`;
    return `<section class="vc-page">${title}<div class="vc-grid">${col('base', tr('変更前（ベース）'))}${col('task', tr('変更後（このタスク）'))}${col('diff', tr('違い'))}</div></section>`;
  }

  function update(c) {
    if (!c || shown.id !== c.id || shown.sig === sigOf(c)) return;
    const body = document.getElementById('detailBody');
    if (body) render(c, body);
  }

  return { init, render, update, visible, statusText, ratioText };
});
