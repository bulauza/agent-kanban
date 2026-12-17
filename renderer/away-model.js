// 「留守のあいだ」: 前に見てから起きたこと（完了・あなた待ち・CI で止まっている…）を、優先順にまとめる。
// DOM には触らない。デスクトップの画面（<script>）・スマホの画面（/away-model.js）・メインプロセス（require）・テストから使う。
//
// 境界: AwayModel = {
//   classify(card, cards, since)            カード1枚の扱い（{ kind, reason, rank, at } か null）
//   summarize(cards, { since, now, repos }) まとめ（{ since, now, counts, newCounts, groups, total, hasNews }）
//   headline(summary)                       一行のまとめ（「前に見てから: 3件完了・2件があなた待ち・1件が CI で止まっている」）
//   groupLabel(key)                         かたまりの見出し
//   Seen: { touch, onReturn, since, markRead } 最後に見た時刻を覚える（storage は localStorage と同じ形）
// }
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AwayModel = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  function tr(key, vars) {
    const i18n = typeof module === 'object' && module.exports ? require('./i18n.js') : root.I18n;
    if (i18n) return i18n.tr(key, vars);
    return vars ? String(key).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)) : key;
  }

  // 並べる順（先にあるものほど、先に対応してほしい）
  // human: マージ・完了したのに、まだ済んでいない人の作業（本番の環境変数・マイグレーションなど）が残っているタスク。
  // ほかのかたまりとは別に数える（完了のかたまりにも出る）。いつ見ても、済むまで出し続ける
  const GROUPS = ['waiting', 'ci', 'failed', 'human', 'done', 'running'];
  const DAY_MS = 24 * 60 * 60 * 1000;
  // これより長く離れていたら「留守だった」とみなす
  const AWAY_MS = 10 * 60 * 1000;
  // 前に見た時刻が分からないときに見る長さ
  const DEFAULT_RANGE_MS = DAY_MS;
  const MAX_ITEMS = 50; // かたまりごとに出す数の上限（多すぎると1画面に収まらない）

  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const latest = (list) => list.reduce((m, x) => Math.max(m, num(x && x.at)), 0);

  // カードが最後に動いた時刻
  function cardTime(c) {
    return Math.max(num(c.mergedAt), num(c.completedAt), num(c.finishedAt), num(c.startedAt), num(c.queuedAt), num(c.createdAt));
  }

  const isChat = (c) => c.kind === 'chat';
  const ciFailed = (c) => !!(c.prChecks && c.prChecks.state === 'FAILURE' && !(num(c.prChecks.pending) > 0));
  const specPending = (c) => c.specState === 'pending' && (c.status === 'review' || c.status === 'failed');
  // まだ済んでいない人の作業（src/human-tasks.js が c.humanTasks に載せたもの）
  const humanLeft = (c) => (Array.isArray(c.humanTasks) ? c.humanTasks : []).filter((x) => x && x.text && !x.done);
  const merged = (c) => c.status === 'done' || (Array.isArray(c.mergedInto) && c.mergedInto.length > 0) || c.prState === 'MERGED';
  // 人の作業のかたまりに入れるか（マージ・完了したタスクだけ。会話のカードは除く）
  function classifyHuman(c) {
    if (!c || isChat(c) || !merged(c)) return null;
    const left = humanLeft(c);
    if (!left.length) return null;
    const shown = left.slice(0, 3).map((x) => x.text).join(' / ');
    const reason = left.length > 3 ? tr('まだ済んでいない人の作業: {items} ほか {n} 件', { items: shown, n: left.length - 3 }) : tr('まだ済んでいない人の作業: {items}', { items: shown });
    return { kind: 'human', reason, rank: 0, at: num(c.mergedAt) || num(c.completedAt) || num(c.finishedAt) || cardTime(c) };
  }
  const subtaskProposal = (c) => !!(c.subtaskProposal && Array.isArray(c.subtaskProposal.items) && (c.status === 'review' || c.status === 'failed'));

  /**
   * カード1枚を、どのかたまりに入れるかを決める
   * @returns {{ kind: string, reason: string, rank: number, at: number } | null} 出さないなら null
   *   rank: かたまりの中の並び（小さいほど先）
   */
  function classify(c, cards, since) {
    if (!c || typeof c !== 'object') return null;
    const perms = Array.isArray(c.permissions) ? c.permissions : [];
    const qs = Array.isArray(c.questions) ? c.questions : [];
    // 質問・許可はタスクを止めているので、会話やサブタスクでも出す
    if (qs.length) return { kind: 'waiting', reason: tr('質問に答えてください'), rank: 0, at: latest(qs) || cardTime(c) };
    if (perms.length) return { kind: 'waiting', reason: tr('操作の許可を待っています'), rank: 0, at: latest(perms) || cardTime(c) };
    if (isChat(c)) return null;
    // サブタスク・Pipeline の枝は、親のカードにまとめて出す（親が見つからないときだけ単独で出す）
    const parentId = c.subtaskOf || (c.relay && c.relay.branchOf) || null;
    if (parentId && Array.isArray(cards) && cards.some((x) => x && x.id === parentId)) return null;
    const at = cardTime(c);
    if (c.status === 'done') {
      const doneAt = num(c.mergedAt) || num(c.completedAt) || num(c.finishedAt);
      if (!doneAt || doneAt < since) return null;
      return { kind: 'done', reason: c.mergedAt ? tr('マージしました') : tr('完了しました'), rank: 0, at: doneAt };
    }
    if (c.status === 'running' || c.status === 'queued') return { kind: 'running', reason: c.status === 'queued' ? tr('順番を待っています') : tr('動いています'), rank: c.status === 'queued' ? 1 : 0, at };
    if (c.status !== 'review' && c.status !== 'failed') return null;
    if (specPending(c)) return { kind: 'waiting', reason: tr('仕様の質問に答えてください'), rank: 0, at };
    if (subtaskProposal(c)) return { kind: 'waiting', reason: tr('サブタスクの分け方を確かめてください'), rank: 0, at };
    if (c.conflict) return { kind: 'failed', reason: tr('コンフリクトで止まっています'), rank: 0, at };
    if (ciFailed(c)) return { kind: 'ci', reason: tr('CI が落ちています'), rank: 0, at };
    if (c.status === 'failed') return { kind: 'failed', reason: c.interrupted ? tr('アプリの終了で中断されました') : tr('エラーで止まりました'), rank: c.interrupted ? 1 : 0, at };
    return { kind: 'waiting', reason: tr('レビューを待っています'), rank: 1, at };
  }

  /**
   * @param {object[]} cards すべてのカード
   * @param {{ since?: number, now?: number, repos?: string[] }} opts
   *   since: 前に見た時刻（無ければ now の 24 時間前）。repos: 出すリポジトリ（省くとすべて）
   */
  function summarize(cards, opts = {}) {
    const now = num(opts.now) || Date.now();
    const since = num(opts.since) > 0 && num(opts.since) <= now ? num(opts.since) : now - DEFAULT_RANGE_MS;
    const list = (Array.isArray(cards) ? cards : []).filter((c) => c && c.id);
    const repos = Array.isArray(opts.repos) && opts.repos.length ? new Set(opts.repos) : null;
    const byKind = Object.fromEntries(GROUPS.map((k) => [k, []]));
    for (const c of list) {
      if (repos && !repos.has(c.repoPath || '')) continue;
      // 人の作業が残っているタスクは、ほかのかたまりとは別に「人の作業が残っている」にも出す
      for (const r of [classify(c, list, since), classifyHuman(c)]) {
        if (!r) continue;
        byKind[r.kind].push({
          id: c.id,
          title: c.title || '',
          repoPath: c.repoPath || '',
          status: c.status || '',
          kind: r.kind,
          reason: r.reason,
          rank: r.rank,
          at: r.at,
          isNew: r.at >= since,
          prUrl: c.prUrl || '',
          ...(c.remote !== undefined ? { remote: !!c.remote } : {}),
        });
      }
    }
    const counts = {};
    const newCounts = {};
    const groups = [];
    for (const k of GROUPS) {
      // 新しく起きたもの → かたまりの中の順 → 新しい順
      const items = byKind[k].sort((a, b) => Number(b.isNew) - Number(a.isNew) || a.rank - b.rank || b.at - a.at);
      counts[k] = items.length;
      newCounts[k] = items.filter((x) => x.isNew).length;
      if (items.length) groups.push({ key: k, label: groupLabel(k), items: items.slice(0, MAX_ITEMS), more: Math.max(0, items.length - MAX_ITEMS) });
    }
    const total = GROUPS.filter((k) => k !== 'running').reduce((s, k) => s + counts[k], 0);
    // 留守のあいだに何か起きたか（動いているだけのものは数えない）
    const hasNews = GROUPS.some((k) => k !== 'running' && newCounts[k] > 0);
    return { since, now, counts, newCounts, groups, total, hasNews };
  }

  function groupLabel(key) {
    if (key === 'waiting') return tr('あなた待ち');
    if (key === 'ci') return tr('CI で止まっている');
    if (key === 'failed') return tr('エラーで止まっている');
    if (key === 'human') return tr('人の作業が残っている');
    if (key === 'done') return tr('完了');
    if (key === 'running') return tr('動いている');
    return key;
  }

  // 一行のまとめ。prefix: false なら「前に見てから: 」を付けない
  function headline(s, { prefix = true } = {}) {
    const c = (s && s.counts) || {};
    const parts = [];
    if (c.done) parts.push(tr('{n}件完了', { n: c.done }));
    if (c.waiting) parts.push(tr('{n}件があなた待ち', { n: c.waiting }));
    if (c.ci) parts.push(tr('{n}件が CI で止まっている', { n: c.ci }));
    if (c.failed) parts.push(tr('{n}件がエラーで止まっている', { n: c.failed }));
    if (c.human) parts.push(tr('{n}件に人の作業が残っている', { n: c.human }));
    const body = parts.length ? parts.join(tr('・')) : tr('新しい出来事はありません');
    return prefix ? tr('前に見てから: {body}', { body }) : body;
  }

  // ---- 最後に見た時刻 ----
  // seen: 最後に画面を見ていた時刻（見ているあいだは少しずつ進める）
  // since: まとめの起点（留守から戻ったときに、そのとき覚えていた seen にする。「ここまで見た」で今にする）
  const SEEN_KEY = 'worktreeKanban.away.seenAt';
  const SINCE_KEY = 'worktreeKanban.away.since';
  const get = (storage, k) => {
    try {
      return num(storage && storage.getItem(k));
    } catch {
      return 0;
    }
  };
  const set = (storage, k, v) => {
    try {
      if (storage) storage.setItem(k, String(v));
    } catch {
      /* 覚えられなくても、まとめは出せる */
    }
  };
  const Seen = {
    // 見ている（画面が前に出ている）あいだに呼ぶ
    touch(storage, now = Date.now()) {
      set(storage, SEEN_KEY, now);
    },
    // 画面に戻った（起動した・前に出た）ときに呼ぶ。しばらく離れていたら、まとめの起点を前に見た時刻にして、それを返す
    onReturn(storage, now = Date.now(), awayMs = AWAY_MS) {
      const seen = get(storage, SEEN_KEY);
      set(storage, SEEN_KEY, now);
      if (seen && seen < now && now - seen >= awayMs) {
        set(storage, SINCE_KEY, seen);
        return seen;
      }
      // 初めて開いた: 起点が無ければ今にする（初回だけは 24 時間を見る）
      if (!get(storage, SINCE_KEY) && !seen) set(storage, SINCE_KEY, now - DEFAULT_RANGE_MS);
      return null;
    },
    since(storage, now = Date.now()) {
      const s = get(storage, SINCE_KEY);
      return s > 0 && s <= now ? s : now - DEFAULT_RANGE_MS;
    },
    markRead(storage, now = Date.now()) {
      set(storage, SINCE_KEY, now);
      set(storage, SEEN_KEY, now);
    },
  };

  return { GROUPS, AWAY_MS, classifyHuman, DEFAULT_RANGE_MS, classify, summarize, headline, groupLabel, cardTime, Seen };
});
