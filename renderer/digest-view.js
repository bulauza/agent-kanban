// 日・週のまとめの画面（ヘッダーの「その他」→「日・週のまとめ」）。
// 期間（この24時間 / この7日間）と範囲（このプロジェクト / すべてのプロジェクト）を選んで、
// 本体（src/digest.js）が作った文章を見せ、コピー・Slack・Notion への投稿をする。
// 設定の「日・週のまとめを使う」がオンのときだけメニューに出る。
// 画面の部品（openModal・runBusy など）は renderer.js のものを使う。
//
// 境界: window.DigestView = { open() }
/* global api, icon, esc, $, state, openModal, closeModal, runBusy, toast */
(function (root) {
  const i18n = typeof module === 'object' && module.exports ? require('./i18n.js') : root.I18n;
  function tr(key, vars) {
    if (i18n) return i18n.tr(key, vars);
    return vars ? String(key).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)) : key;
  }

  const view = { period: 'day', scope: 'repo' };

  // 投稿の結果を、画面に出す文にする
  function postResultText(res) {
    const names = (res.posted || []).map((t) => (t === 'slack' ? 'Slack' : 'Notion')).join(tr('・'));
    const ok = names ? tr('{targets} に投稿しました', { targets: names }) : '';
    return [ok, ...(res.errors || [])].filter(Boolean).join('\n');
  }

  function formHtml() {
    const opt = (v, cur, label) => `<option value="${v}" ${v === cur ? 'selected' : ''}>${label}</option>`;
    return `<h2>${icon('note')}${tr('日・週のまとめ')}</h2>
      <p class="muted small">${tr('マージしたもの・レビュー待ち・止まっているもの・使った金額を文章にします。毎日決まった時刻に投稿するには、タスクスケジューラで「日・週のまとめを書く」を登録します。')}</p>
      <div class="digest-opts">
        <label class="field"><span>${tr('期間')}</span><select id="digestPeriod">${opt('day', view.period, tr('この24時間'))}${opt('week', view.period, tr('この7日間'))}</select></label>
        <label class="field"><span>${tr('対象')}</span><select id="digestScope">${opt('repo', view.scope, tr('このプロジェクト'))}${opt('all', view.scope, tr('すべてのプロジェクト'))}</select></label>
      </div>
      <textarea id="digestText" class="digest-text" rows="16" readonly></textarea>
      <div class="modal-actions">
        <button class="btn ghost" id="digestClose">${tr('閉じる')}</button>
        <span class="spacer"></span>
        <button class="btn ghost" id="digestNotion" title="${esc(tr('設定の「連携」の Notion で決めたページの下に、子ページを作ります'))}">${tr('Notion に投稿')}</button>
        <button class="btn ghost" id="digestSlack" title="${esc(tr('設定の「連携」の Slack で決めた、通知を投稿するチャンネルに投稿します'))}">${tr('Slack に投稿')}</button>
        <button class="btn primary" id="digestCopy">${tr('コピー')}</button>
      </div>`;
  }

  async function refresh() {
    const box = $('digestText');
    if (!box) return;
    box.value = tr('まとめを作っています…');
    try {
      const r = await api.previewDigest({ period: view.period, scope: view.scope });
      if ($('digestText')) $('digestText').value = r.text;
    } catch (e) {
      if ($('digestText')) $('digestText').value = '';
      toast(e.message);
    }
  }

  async function post(target) {
    await runBusy(tr('まとめを投稿しています…'), async () => {
      const res = await api.postDigest({ period: view.period, scope: view.scope, targets: [target] });
      const msg = postResultText(res);
      toast(msg, res.errors && res.errors.length ? 'error' : 'ok');
    });
  }

  function open() {
    if (!state.board.settings.digestEnabled) return toast(tr('日・週のまとめは設定でオフになっています。設定の「全般」でオンにしてください'));
    if (!state.board.settings.repoPath) view.scope = 'all';
    openModal(formHtml(), () => {
      $('digestPeriod').onchange = () => ((view.period = $('digestPeriod').value), refresh());
      $('digestScope').onchange = () => ((view.scope = $('digestScope').value), refresh());
      $('digestClose').onclick = closeModal;
      $('digestCopy').onclick = () => navigator.clipboard.writeText($('digestText').value).then(() => toast(tr('コピーしました'), 'ok'), () => toast(tr('コピーできませんでした')));
      $('digestSlack').onclick = () => post('slack');
      $('digestNotion').onclick = () => post('notion');
      refresh();
    });
  }

  root.DigestView = { open, postResultText };
})(typeof self !== 'undefined' ? self : this);
