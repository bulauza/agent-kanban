// 詳細パネルの「動作確認」タブ: エージェントが内蔵ブラウザで実際に操作して確かめたときの録画（GIF）と手順
// 操作と録画はメインプロセス（src/agent-verify.js）。ここでは結果を出すだけ
//
// 境界: window.VerifyView = {
//   init(deps)       renderer.js の部品（api・esc・settings）を受け取る
//   render(c, body)  タブを描く
//   update(c)        カードが変わった（録画が進んだ・終わったときだけ描き直す）
//   visible(c, s)    タブを出すか（プロジェクトの設定が ON か、前に録画した結果がある）
// }
// テストからは純粋な関数（visible・resultText・stepText・sigOf）を使う
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.VerifyView = api;
})(typeof self !== 'undefined' ? self : this, function (root) {
  const i18n = typeof module === 'object' && module.exports ? require('./i18n.js') : root.I18n;
  function tr(key, vars) {
    if (i18n) return i18n.tr(key, vars);
    return vars ? String(key).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)) : key;
  }

  const runsOf = (c) => (c && c.agentVerify && Array.isArray(c.agentVerify.runs) ? c.agentVerify.runs : []);

  function visible(c, settings) {
    if (!c) return false;
    if (runsOf(c).length || (c.agentVerify && c.agentVerify.active)) return true;
    if (c.kind === 'chat' || !c.worktreePath || c.readOnly) return false;
    return !!(settings && settings.agentVerify === true);
  }

  function resultText(r) {
    if (r.result === 'pass') return tr('確かめられました');
    if (r.result === 'fail') return tr('問題がありました');
    return tr('途中で終わりました');
  }

  const ACTION_LABELS = { open: '開く', click: 'クリック', type: '入力', press: 'キー', scroll: 'スクロール', wait: '待つ', snapshot: '画面を見る' };
  function stepText(x) {
    const label = ACTION_LABELS[x.action] ? tr(ACTION_LABELS[x.action]) : x.action;
    return x.detail ? `${label}: ${x.detail}` : label;
  }

  // 描き直すかを決める印（録画の進み具合・終わった録画）
  function sigOf(c) {
    const v = c && c.agentVerify;
    if (!v) return '';
    const cur = v.current || {};
    return `${v.active ? 1 : 0}:${cur.steps || 0}:${cur.frames || 0}:${runsOf(c)
      .map((r) => r.id)
      .join(',')}`;
  }

  let d = null; // renderer.js の部品
  let shown = { id: null, sig: '' };
  const cache = new Map(); // cardId → { key, data }（GIF は大きいので、録画が増えたときだけ取り直す）

  function init(deps) {
    d = deps;
  }

  function timeText(ms) {
    try {
      return new Date(ms).toLocaleString(i18n && i18n.locale ? i18n.locale() : undefined, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    } catch {
      return '';
    }
  }

  async function render(c, body) {
    shown = { id: c.id, sig: sigOf(c) };
    const v = c.agentVerify || null;
    const on = d.settings().agentVerify === true;
    const cur = v && v.active ? v.current || {} : null;
    const head = cur
      ? `<div class="av-status"><span class="spinner"></span>${d.esc(tr('エージェントが内蔵ブラウザで操作しています（操作 {n} 回・{frames} コマ）', { n: cur.steps || 0, frames: cur.frames || 0 }))}${cur.url ? ` <code>${d.esc(cur.url)}</code>` : ''}</div>`
      : runsOf(c).length
        ? ''
        : `<p class="muted">${d.esc(on ? tr('まだ録画はありません。エージェントが画面に関わる変更をしたら、内蔵ブラウザで実際に操作して確かめ、ここに録画を残します') : tr('このプロジェクトでは動作確認が OFF です。設定の「スクリプト」で ON にできます'))}</p>`;
    body.innerHTML = `<div class="pad av">${head}<div id="avRuns"></div></div>`;
    const runs = runsOf(c);
    if (!runs.length) return;
    const box = body.querySelector('#avRuns');
    const key = runs.map((r) => r.id).join(',');
    let hit = cache.get(c.id);
    if (!hit || hit.key !== key) {
      box.innerHTML = `<div class="muted small">${tr('録画を読み込んでいます…')}</div>`;
      let data = null;
      try {
        data = await d.api.agentVerifyResult(c.id);
      } catch (err) {
        box.textContent = (err && err.message) || String(err);
        return;
      }
      hit = { key, data };
      cache.set(c.id, hit);
      if (shown.id !== c.id || !box.isConnected) return;
    }
    box.innerHTML = (hit.data.runs || [])
      .slice()
      .reverse()
      .map(runHtml)
      .join('');
  }

  function runHtml(r) {
    const cls = r.result === 'pass' ? 'pass' : r.result === 'fail' ? 'fail' : 'unfinished';
    const steps = (r.steps || []).map((x) => `<li class="${x.ok ? '' : 'err'}">${d.esc(stepText(x))}${x.ok ? '' : `<div class="av-step-err">${d.esc(x.error || '')}</div>`}</li>`).join('');
    const media = r.gif ? `<img class="av-gif" src="${d.esc(r.gif)}" alt="${d.esc(tr('動作確認の録画'))}" />` : `<div class="muted small">${d.esc(r.error ? tr('録画を保存できませんでした: {reason}', { reason: r.error }) : tr('録画はありません'))}</div>`;
    return `<section class="av-run">
      <div class="av-run-title"><span class="av-badge ${cls}">${d.esc(resultText(r))}</span> <span class="muted small">${d.esc(timeText(r.endedAt || r.startedAt))}${r.url ? ` · ${d.esc(r.url)}` : ''}</span></div>
      ${r.summary ? `<p class="av-summary">${d.esc(r.summary)}</p>` : ''}
      <div class="av-body">${media}<ol class="av-steps">${steps}</ol></div>
    </section>`;
  }

  function update(c) {
    if (!c || shown.id !== c.id || shown.sig === sigOf(c)) return;
    const body = document.getElementById('detailBody');
    if (body) render(c, body);
  }

  return { init, render, update, visible, resultText, stepText, sigOf };
});
