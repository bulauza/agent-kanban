'use strict';
// メニューバー（タスクトレイ）に常駐する小窓の決まり。DOM・Electron には触らない。
// - counts(cards): 走っている数と、自分待ちの数（受信箱と同じ src/inbox.js の collect で数える）
// - title / tooltip: Mac のメニューバーの文字と、ツールチップ
// - popupItems(inbox): 小窓に並べる項目（古い順）
// - answersFrom(questions, picks): 質問のフォームで選んだもの・書いたものを、回答（card:answer と同じ形）にする
// - popupBounds(...): 小窓をアイコンの近くに置く位置
// - drawIcon(size, opts): アイコンの絵（BGRA のビットマップ）。自分待ちがあるときは印（赤い丸）を付ける
// 本体（src/tray.js）と小窓の画面（renderer/tray-view.js）の両方から使う。
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TrayModel = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  const isNode = typeof module === 'object' && module.exports;
  const Inbox = isNode ? require('./inbox') : root.Inbox;
  function tr(key, vars) {
    const i18n = isNode ? require('../renderer/i18n.js') : root.I18n;
    if (i18n) return i18n.tr(key, vars);
    return vars ? String(key).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)) : key;
  }

  /** 全部のリポジトリのタスクから、走っている数と自分待ちの数を数える */
  function counts(cards) {
    const list = Array.isArray(cards) ? cards : [];
    const running = list.filter((c) => c && c.status === 'running').length;
    const waiting = Inbox.count(Inbox.collect(list));
    return { running, waiting };
  }

  /** Mac のメニューバーでアイコンの横に出す文字。どちらも 0 なら出さない */
  function title(n) {
    const parts = [];
    if (n && n.running) parts.push(`▶${n.running}`);
    if (n && n.waiting) parts.push(`●${n.waiting}`);
    return parts.join(' ');
  }

  /** ツールチップ（Windows・Linux は数をここで見せる） */
  function tooltip(n) {
    return `Worktree Kanban — ${tr('実行中 {running} 件・自分待ち {waiting} 件', { running: (n && n.running) || 0, waiting: (n && n.waiting) || 0 })}`;
  }

  // パスの最後のフォルダ名（Windows の区切りも見る）
  function folderName(p) {
    const parts = String(p || '').split(/[\\/]+/).filter(Boolean);
    return parts.length ? parts[parts.length - 1] : '';
  }

  /**
   * 小窓に並べる項目。受信箱の項目（src/inbox.js の collect）を古い順にし、画面に要るものだけにする
   * @returns {Array<{key, kind, cardId, reqId?, title, repo, repoPath, agent, toolName?, summary?, questions?}>}
   */
  function popupItems(inbox) {
    return (Array.isArray(inbox) ? inbox : [])
      .filter((it) => it && it.key && it.card && it.card.id)
      .slice()
      .sort((a, b) => (Number(a.at) || 0) - (Number(b.at) || 0))
      .map((it) => {
        const base = { key: it.key, kind: it.kind, cardId: it.card.id, title: String(it.card.title || ''), repo: folderName(it.card.repoPath), repoPath: String(it.card.repoPath || ''), agent: it.card.agent || 'claude' };
        if (it.kind === 'permission') return { ...base, reqId: it.reqId, toolName: String(it.toolName || ''), summary: String(it.summary || '') };
        if (it.kind === 'question') return { ...base, reqId: it.reqId, questions: cleanQuestions(it.questions) };
        return { ...base, questions: cleanQuestions(it.questions) };
      });
  }

  function cleanQuestions(qs) {
    return (Array.isArray(qs) ? qs : [])
      .filter((q) => q && q.question)
      .map((q) => ({
        question: String(q.question),
        header: String(q.header || ''),
        multiSelect: !!q.multiSelect,
        options: (Array.isArray(q.options) ? q.options : []).filter((o) => o && o.label).map((o) => ({ label: String(o.label), description: String(o.description || '') })),
      }));
  }

  /**
   * フォームの入力から回答を作る（デスクトップの collectAnswers と同じ決まり。複数選択は「, 」でつなぐ）
   * @param picks 質問ごとの { selected: string[]（選んだ選択肢の label。「その他」は '__other__'）, other: string }
   */
  function answersFrom(questions, picks) {
    const answers = {};
    (Array.isArray(questions) ? questions : []).forEach((q, i) => {
      const p = (Array.isArray(picks) && picks[i]) || {};
      const other = String(p.other || '').trim();
      const picked = Array.isArray(p.selected) ? p.selected : [];
      const vals = picked.filter((v) => v !== '__other__');
      if (other && (picked.includes('__other__') || !vals.length || q.multiSelect)) vals.push(other);
      answers[q.question] = vals.join(', ');
    });
    return answers;
  }

  /** まだ答えていない質問（エージェントの質問は全部に答える必要がある） */
  function missingAnswer(questions, answers) {
    return (Array.isArray(questions) ? questions : []).find((q) => !String((answers && answers[q.question]) || '').trim()) || null;
  }

  /**
   * 小窓の位置。アイコンの真下（画面の下にトレイがあるときは真上）に、横はアイコンの中央に合わせて置き、画面からはみ出さないようにする
   * @param tray アイコンの位置 {x,y,width,height}。分からない（Linux など）ときは null か大きさ 0
   * @param size 小窓の大きさ {width,height}
   * @param area その画面の作業領域 {x,y,width,height}
   * @param cursor マウスの位置 {x,y}（アイコンの位置が分からないときに使う）
   */
  function popupBounds(tray, size, area, cursor) {
    const w = size.width;
    const h = size.height;
    const known = tray && tray.width > 0 && tray.height > 0;
    const anchor = known ? { x: tray.x + tray.width / 2, top: tray.y, bottom: tray.y + tray.height } : { x: (cursor && cursor.x) || area.x + area.width, top: (cursor && cursor.y) || area.y, bottom: (cursor && cursor.y) || area.y };
    const below = anchor.top < area.y + area.height / 2;
    let x = Math.round(anchor.x - w / 2);
    let y = below ? Math.round(anchor.bottom + 4) : Math.round(anchor.top - h - 4);
    x = Math.max(area.x, Math.min(x, area.x + area.width - w));
    y = Math.max(area.y, Math.min(y, area.y + area.height - h));
    return { x, y, width: w, height: h };
  }

  /**
   * アイコンの絵（カンバンの3つの列）を BGRA のビットマップで描く
   * @param size 一辺のピクセル数
   * @param opts.template Mac のメニューバー用（黒だけ。OS が明るさに合わせて色を変える）
   * @param opts.dot 自分待ちの印（右上の赤い丸）を付ける
   * @returns {Buffer|Uint8Array} size*size*4 バイト（B,G,R,A の順）
   */
  function drawIcon(size, opts = {}) {
    const s = Math.max(8, Math.floor(size) || 32);
    const buf = isNode ? Buffer.alloc(s * s * 4) : new Uint8Array(s * s * 4);
    const put = (x, y, [r, g, b, a]) => {
      if (x < 0 || y < 0 || x >= s || y >= s) return;
      const i = (y * s + x) * 4;
      buf[i] = b;
      buf[i + 1] = g;
      buf[i + 2] = r;
      buf[i + 3] = a;
    };
    const color = opts.template ? [0, 0, 0, 255] : [79, 124, 255, 255];
    const u = s / 32; // 32 ピクセルを基準にした大きさ
    // 列ごとの [左, 幅, 上, 下]（下に行くほどカードが少ない）
    const cols = [
      [3, 7, 4, 28],
      [13, 7, 4, 21],
      [23, 7, 4, 14],
    ];
    for (const [x0, w0, y0, y1] of cols) {
      for (let y = Math.round(y0 * u); y < Math.round(y1 * u); y++) {
        for (let x = Math.round(x0 * u); x < Math.round((x0 + w0) * u); x++) put(x, y, color);
      }
    }
    if (opts.dot) {
      const cx = 25 * u;
      const cy = 7 * u;
      const r = 6.5 * u;
      const edge = r + 1.5 * u;
      for (let y = 0; y < s; y++) {
        for (let x = 0; x < s; x++) {
          const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
          if (d <= r) put(x, y, [255, 77, 79, 255]);
          else if (d <= edge) put(x, y, [0, 0, 0, 0]); // 丸のまわりを抜いて、列と見分けやすくする
        }
      }
    }
    return buf;
  }

  return { counts, title, tooltip, popupItems, answersFrom, missingAnswer, popupBounds, drawIcon, folderName };
});
