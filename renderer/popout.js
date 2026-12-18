// タスクの詳細を別のウィンドウで開く（画面側とアプリ本体の両方から使う）
// 別ウィンドウは index.html?popout=<タスクの ID> で開き、ボードを出さずに、そのタスクの詳細だけをウィンドウいっぱいに出す。
// ウィンドウの管理（置く場所・前に出す・閉じる）は src/popout-windows.js
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./i18n').tr);
  else root.Popout = factory(function () {
    return root.tr.apply(null, arguments);
  });
})(typeof self !== 'undefined' ? self : this, function (tr) {
  const POPOUT_PARAM = 'popout';

  const validId = (id) => typeof id === 'string' && id.length > 0 && id.length <= 200 && !/[\s/\\?#&]/.test(id);

  // 画面の URL のクエリ（loadFile の query に渡す）
  function popoutQuery(cardId) {
    if (!validId(cardId)) throw new Error('bad card id');
    return { [POPOUT_PARAM]: cardId };
  }

  // 画面側で、別ウィンドウとして開かれたか（開いたタスクの ID）を読む
  function parsePopout(search) {
    try {
      const id = new URLSearchParams(String(search || '')).get(POPOUT_PARAM);
      return validId(id) ? id : null;
    } catch {
      return null;
    }
  }

  // 別ウィンドウの画面が受け取ったボード: popoutCards（今のボードに無いが、別ウィンドウで出しているタスク）を cards に足す
  function mergePopoutCards(board) {
    if (!board || !Array.isArray(board.popoutCards) || !board.popoutCards.length) return board;
    const have = new Set((board.cards || []).map((c) => c.id));
    return { ...board, cards: [...(board.cards || []), ...board.popoutCards.filter((c) => c && !have.has(c.id))] };
  }

  // 詳細のタイトルの行に出すボタン（メイン: 別のウィンドウで開く / 別ウィンドウ: メインのウィンドウに戻す）
  function titleButtonHtml(popout, icon) {
    if (popout) return `<button class="icon d-popout" id="popoutDetail" type="button" title="${tr('メインのウィンドウの詳細パネルに戻して、このウィンドウを閉じます')}" aria-label="${tr('メインのウィンドウに戻す')}">${icon('popin')}</button>`;
    return `<button class="icon d-popout" id="popoutDetail" type="button" title="${tr('このタスクを別のウィンドウで開きます（2つ目の画面で大きく見られます）')}" aria-label="${tr('別のウィンドウで開く')}">${icon('popout')}</button>`;
  }

  // ボードのカードに付ける印（別のウィンドウで出しているタスク）
  const cardMarkHtml = (icon) => `<span class="popout-chip" title="${tr('別のウィンドウで開いています。押すと、そのウィンドウを前に出します')}">${icon('popout')}</span>`;

  // ✕ の説明（別ウィンドウでは、ウィンドウそのものを閉じる）
  const closeTitle = (popout) => (popout ? tr('このウィンドウを閉じる') : tr('閉じる'));

  // ウィンドウの題名
  const windowTitle = (c) => (c && c.title ? `${c.title} — Worktree Kanban` : 'Worktree Kanban');

  return { POPOUT_PARAM, validId, popoutQuery, parsePopout, mergePopoutCards, titleButtonHtml, cardMarkHtml, closeTitle, windowTitle };
});
