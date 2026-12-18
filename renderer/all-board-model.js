// 全部のリポジトリを1枚で見るボード（all-board-view.js）のもと。DOM には触らない。
// - リポジトリの色: フォルダ名から決める。タブで開いているリポジトリどうしは、同じ色にならないようにずらす
// - ほかのタブのカードを、画面に送る前に軽くする（slimCard。メインプロセスの boardState から使う）
// - 列（Todo・実行中・レビュー・完了）への振り分けと、列の中の並び（あなた待ち → 優先度 → 新しい順）
// - 順番待ちの、全部のリポジトリを通した順番（src/agent.js の pump と同じ並べ方）
// メインプロセス・レンダラ・テストの3か所から使う。画面の言葉は持たない。
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AllBoardModel = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  const isNode = typeof module === 'object' && module.exports;
  const Priority = isNode ? require('../src/priority.js') : root.Priority;
  const BoardColumns = isNode ? require('./board-columns.js') : root.BoardColumns;

  // 列（段階）。リポジトリごとに列の設定が違うことがあるので、共通の段階で並べる
  const STAGES = ['todo', 'running', 'review', 'done'];
  // 完了の列に出す数（新しいものから）。残りは「ほか N 件」にする
  const DONE_LIMIT = 30;

  // リポジトリの色。ダーク・ライトのどちらの背景でも見分けやすいもの（10 色）
  const PALETTE = ['#4f8cff', '#f0883e', '#3fb950', '#d2a8ff', '#ff7b9c', '#2ec4c4', '#e3b341', '#a371f7', '#8ac926', '#ff6b6b'];

  // パスの末尾のフォルダ名（Windows / WSL の \ にも対応）
  function folderName(p) {
    const s = String(p || '').replace(/[\\/]+$/, '');
    const i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
    return i >= 0 ? s.slice(i + 1) : s;
  }

  // 文字列から決まった数を作る（FNV-1a）
  function hash(s) {
    let h = 0x811c9dc5;
    for (const ch of String(s)) {
      h ^= ch.codePointAt(0);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h >>> 0;
  }

  // リポジトリ名だけで決まる色の番号
  function colorIndex(path) {
    return hash(folderName(path) || path || '') % PALETTE.length;
  }

  // リポジトリごとの色。tabs（タブの順）どうしは、同じ色にならないように次の空いている色へずらす。
  // タブにないリポジトリは、名前だけで決まる色。戻り値: (path) => '#rrggbb'
  function colorsFor(tabs) {
    const map = new Map();
    const used = new Set();
    for (const p of Array.isArray(tabs) ? tabs : []) {
      const path = String(p || '');
      if (!path || map.has(path)) continue;
      let i = colorIndex(path);
      for (let k = 0; k < PALETTE.length && used.has(i); k++) i = (i + 1) % PALETTE.length;
      used.add(i);
      map.set(path, PALETTE[i]);
    }
    return (path) => map.get(String(path || '')) || PALETTE[colorIndex(path)];
  }

  // ほかのタブのカードを画面に送るときに外す、重い項目（指示の全文・最後の出力・会話の一覧など）。
  // 全部のリポジトリのボード・タイムライン・優先度の判断には使わない
  const HEAVY_KEYS = ['prompt', 'lastText', 'lastPromptSent', 'sessions', 'btw', 'adr', 'learnings', 'activity', 'diffQuestions', 'diffTour', 'reviewComments', 'pendingPrompt', 'progressReport', 'rewind', 'overlaps', 'character'];
  function slimCard(c) {
    if (!c || typeof c !== 'object') return c;
    const out = { ...c };
    for (const k of HEAVY_KEYS) delete out[k];
    return out;
  }

  const isChat = (c) => !!c && c.kind === 'chat';

  // 親がいるサブタスク・Pipeline の枝か（全部のボードでは親のカードに数だけ出す）
  function parentIdOf(c) {
    if (!c) return '';
    if (c.subtaskOf && c.subtaskOf.parent) return c.subtaskOf.parent;
    if (c.relay && c.relay.branchOf && c.relay.branchOf.parent) return c.relay.branchOf.parent;
    return '';
  }

  // あなたの操作を待っているか（ボードの needsYou と同じ考え。カードだけで分かる範囲）
  function needsYou(c) {
    if (!c) return false;
    if ((c.questions || []).length || (c.permissions || []).length) return true;
    if (c.interrupted && c.status !== 'running' && c.status !== 'queued') return true;
    if ((c.status === 'review' || c.status === 'failed') && (c.awaitingReply || c.specState === 'pending')) return true;
    if (c.conflict && !c.conflict.resolving && c.status === 'review') return true;
    return false;
  }

  // 順番待ちの、全部のリポジトリを通した順番（1 から）。src/agent.js の pump と同じ並べ方
  // （「今すぐ始める」が先、そのあと優先度の高い順・待ち始めた順。会話は数えない）
  function queueOrder(cards) {
    const byId = new Map((cards || []).filter(Boolean).map((c) => [c.id, c]));
    const priorityOf = (c) => {
      if (c.priority) return Priority.clean(c.priority);
      const p = byId.get(parentIdOf(c));
      return p && p !== c && p.priority ? Priority.clean(p.priority) : Priority.DEFAULT;
    };
    const queued = [...byId.values()].filter((c) => c.status === 'queued' && !isChat(c));
    queued.sort((a, b) => (b.startNow ? 1 : 0) - (a.startNow ? 1 : 0) || Priority.compareQueue(a, b, priorityOf));
    const out = new Map();
    queued.forEach((c, i) => out.set(c.id, i + 1));
    return out;
  }

  // 列の中の並び: あなた待ち → 優先度の高い順 → 新しい順（完了の列は終わった順）
  function compareIn(stage) {
    return (a, b) => {
      if (stage === 'done') return (Number(b.finishedAt) || Number(b.createdAt) || 0) - (Number(a.finishedAt) || Number(a.createdAt) || 0);
      return (needsYou(b) ? 1 : 0) - (needsYou(a) ? 1 : 0) || Priority.rank(b.priority) - Priority.rank(a.priority) || (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0);
    };
  }

  /**
   * 全部のリポジトリのボードを作る
   * @param {object[]} cards 全部のリポジトリのカード（会話・あとで・サブタスクも入っていてよい）
   * @param {{ repos?: string[], hidden?: string[], doneLimit?: number }} opts
   *   repos: タブの順のリポジトリ（この順で絞り込みの札を並べる。ここにないリポジトリのカードは出さない）
   *   hidden: 絞り込みで隠しているリポジトリ
   * @returns {{ columns: {stage, cards, more}[], repos: {path, name, total, attention, running, hidden}[], attention: number, running: number, queueOrder: Map, childCount: Map }}
   */
  function build(cards, opts = {}) {
    const repos = [...new Set((opts.repos || []).map((p) => String(p || '')).filter(Boolean))];
    const hidden = new Set((opts.hidden || []).map(String));
    const doneLimit = Number(opts.doneLimit) > 0 ? Number(opts.doneLimit) : DONE_LIMIT;
    const all = (cards || []).filter((c) => c && repos.includes(c.repoPath));
    const ids = new Set(all.map((c) => c.id));
    // 親のカードがボードにあるサブタスク・枝は、親に数だけ出す
    const childCount = new Map();
    const board = [];
    for (const c of all) {
      if (isChat(c) || c.later) continue;
      const parent = parentIdOf(c);
      if (parent && ids.has(parent)) {
        childCount.set(parent, (childCount.get(parent) || 0) + 1);
        continue;
      }
      board.push(c);
    }
    const repoInfo = repos.map((path) => {
      const mine = board.filter((c) => c.repoPath === path);
      return {
        path,
        name: folderName(path),
        total: mine.length,
        attention: mine.filter(needsYou).length,
        running: mine.filter((c) => c.status === 'running').length,
        hidden: hidden.has(path),
      };
    });
    const shown = board.filter((c) => !hidden.has(c.repoPath));
    const columns = STAGES.map((stage) => {
      const list = shown.filter((c) => BoardColumns.stageOf(c) === stage).sort(compareIn(stage));
      if (stage === 'done' && list.length > doneLimit) return { stage, cards: list.slice(0, doneLimit), more: list.length - doneLimit };
      return { stage, cards: list, more: 0 };
    });
    return {
      columns,
      repos: repoInfo,
      attention: shown.filter(needsYou).length,
      // 同時に動かす数の上限は全部のリポジトリで共有するので、隠しているリポジトリも数える
      running: all.filter((c) => c.status === 'running' && !isChat(c)).length,
      queueOrder: queueOrder(all),
      childCount,
    };
  }

  // 絞り込みで隠すリポジトリ（この PC に覚える）。読めない・壊れているときは何も隠さない
  const HIDDEN_KEY = 'agent-kanban.allBoard.hidden';
  function loadHidden(storage) {
    try {
      const v = JSON.parse(storage.getItem(HIDDEN_KEY) || '[]');
      return Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x) : [];
    } catch {
      return [];
    }
  }
  function saveHidden(storage, list) {
    try {
      storage.setItem(HIDDEN_KEY, JSON.stringify([...new Set(list)].slice(0, 50)));
    } catch {
      // 覚えられないだけなので、表示は止めない
    }
  }
  function toggleHidden(list, path) {
    const s = new Set(list || []);
    if (s.has(path)) s.delete(path);
    else s.add(path);
    return [...s];
  }

  return { STAGES, DONE_LIMIT, PALETTE, HEAVY_KEYS, HIDDEN_KEY, folderName, colorIndex, colorsFor, slimCard, parentIdOf, needsYou, queueOrder, build, loadHidden, saveHidden, toggleHidden };
});
